import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Link2 } from 'lucide-react';
import { apiService, type InvoiceDocumentLink, type InvoiceDocumentLinksDto } from '../../services/api';
import { formatReportDateTime } from '../../utils/reportDateFormatting';
import { PaymentContractReview } from './PaymentContractReview';
import { PrintApprovedCorrection } from './PaymentCorrectionPrint';
import { PaymentServiceReview } from './PaymentServiceReview';

const names = { invoice: 'Счёт', act: 'Акт', payment: 'Платёж', accrual: 'Начисление' };
const states = { draft: 'Черновик', correction: 'Только корректировка', review: 'Нужна проверка' };

type Props = { timeZoneId?: string | null } & ({
  source?: never;
  invoiceId: number;
  read: (id: number, signal: AbortSignal) => Promise<InvoiceDocumentLinksDto>;
} | {
  source: 'act' | 'payment';
  documentId: number;
  invoiceId?: number | null;
});

export function InvoiceDocumentLinks(props: Props) {
  const panel = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<'closed' | 'loading' | 'ready' | 'error'>('closed');
  const [links, setLinks] = useState<InvoiceDocumentLinksDto | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setState('loading');
    setLinks(null);
    try {
      const data = props.source
        ? await apiService.getInvoiceLinksFrom(props.source, props.documentId, current.signal)
        : await props.read(props.invoiceId, current.signal);
      if (current.signal.aborted) return;
      const sourceRows = props.source === 'act' ? data.acts : data.payments;
      if ((props.invoiceId != null && data.invoice.id !== props.invoiceId)
        || (props.source && !sourceRows.some(row => row.kind === props.source && row.id === props.documentId))) {
        throw new Error('Связи документа изменились');
      }
      setLinks(data);
      setState('ready');
    } catch {
      if (!current.signal.aborted) setState('error');
    }
  }

  function toggle() {
    if (state === 'closed') {
      void load();
      return;
    }
    request.current?.abort();
    setState('closed');
    setLinks(null);
  }

  function describe(row: InvoiceDocumentLink) {
    if (!links) return null;
    const different = row.kind !== 'invoice' && row.contractIds.length > 0 && links.invoice.contractIds.length > 0
      && row.contractIds.some(id => !links.invoice.contractIds.includes(id));
    return (
      <li key={`${row.kind}-${row.id}`} className="min-w-0 space-y-1 py-2 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-medium text-slate-900">{names[row.kind]} {row.number?.trim() ? `№ ${row.number}` : `#${row.id}`}</span>
          <span className={row.handling === 'draft' ? 'text-xs text-slate-600' : 'text-xs font-medium text-amber-900'}>
            {states[row.handling]}
          </span>
        </div>
        {props.source === row.kind && props.documentId === row.id && (
          <p className="text-xs font-medium text-blue-800">Открытый документ</p>
        )}
        {row.contractIds.length > 0 && (
          <p className="text-xs text-slate-600">
            {row.contractIds.map(id => `Договор № ${links.contracts[id] || id}`).join(', ')}
            {different && <strong className="mt-1 block text-amber-900">В документе указан другой договор</strong>}
          </p>
        )}
        {row.kind === 'payment' && row.approvedContractChange && (
          <div className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-950">
            <p className="font-medium">{row.approvedContractChange.outdated ? 'Ранее согласованная замена договора' : 'Согласована замена договора'}</p>
            <p>{row.approvedContractChange.fromNumber ? `№ ${row.approvedContractChange.fromNumber}` : 'Без договора'} → № {row.approvedContractChange.toNumber}</p>
            <p><time dateTime={row.approvedContractChange.decidedAt}>{formatReportDateTime(row.approvedContractChange.decidedAt, props.timeZoneId ?? 'UTC')}</time>
              {!props.timeZoneId && ' UTC'}{!row.approvedContractChange.outdated && ' · Платёж не изменён'}</p>
            {row.approvedContractChange.outdated ? (
              <p className="mt-1 font-medium text-amber-900">После согласования документы изменились. Печать недоступна.</p>
            ) : row.canPrintPaymentCorrection && (
              <PrintApprovedCorrection invoiceId={links.invoice.id} paymentId={row.id}
                decision={row.approvedContractChange} timeZoneId={props.timeZoneId} />
            )}
          </div>
        )}
        {row.kind === 'payment' && (props.source !== 'payment' || props.documentId !== row.id)
          && (row.canReviewService || row.serviceCorrection) && (
          <PaymentServiceReview paymentId={row.id} canEdit={!!row.canReviewService} canPrint={!!row.canPrintService}
            applied={row.serviceCorrection} timeZoneId={props.timeZoneId} onApplied={serviceCorrection =>
              setLinks(previous => previous && ({
                ...previous,
                payments: previous.payments.map(item => item.id === row.id ? { ...item, serviceCorrection } : item),
              }))} />
        )}
        {row.kind === 'payment' && row.handling === 'correction' && row.canRequestPaymentReview && (
          <PaymentContractReview invoiceId={links.invoice.id} paymentId={row.id} timeZoneId={props.timeZoneId}
            onApproved={decision => setLinks(previous => previous && ({
              ...previous,
              payments: previous.payments.map(item => item.id === row.id ? { ...item, approvedContractChange: decision } : item),
            }))} />
        )}
      </li>
    );
  }

  return (
    <div className="min-w-0 text-sm sm:col-span-2">
      <button ref={disclosure} type="button" className="inline-flex min-h-9 items-center gap-2 rounded text-left font-medium text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-500"
        onClick={toggle} aria-expanded={state !== 'closed'} aria-controls={panel}>
        <Link2 aria-hidden="true" className="h-4 w-4" />
        Связанные документы
        {state === 'closed' ? <ChevronDown aria-hidden="true" size={16} /> : <ChevronUp aria-hidden="true" size={16} />}
      </button>
      <div id={panel} hidden={state === 'closed'} aria-busy={state === 'loading'}>
        {state === 'loading' && <p role="status">Загружаем связи счёта…</p>}
        {state === 'error' && (
          <div role="alert" className="flex flex-wrap gap-2 text-rose-700">
            Не удалось загрузить связи счёта.
            <button type="button" className="font-medium text-blue-700 underline" onClick={() => {
              disclosure.current?.focus();
              void load();
            }}>Повторить</button>
          </div>
        )}
        {links && (
          <>
            <p className="text-xs text-slate-600">Только доступные вам документы. Изменения в форме здесь ещё не учтены.</p>
            <ul className="divide-y divide-slate-200">{[links.invoice, ...links.acts, ...links.payments].map(describe)}</ul>
            {links.truncated && <p role="status" className="text-xs text-amber-900">Показана часть связей. Проверьте документы в журналах.</p>}
          </>
        )}
      </div>
    </div>
  );
}
