import { useEffect, useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { apiService, type InvoiceDocumentLink, type PaymentContractPrint, type PaymentServicePrint } from '../../services/api';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatReportDateTime } from '../../utils/reportDateFormatting';

function paymentCorrectionSheet(doc: Document, data: PaymentContractPrint | PaymentServicePrint, zone: string) {
  const number = (value: string | null, id: number) => value?.trim() ? `№ ${value}` : `#${id}`;
  const service = 'applied' in data ? data.applied : null;
  const decided = formatReportDateTime('applied' in data ? data.applied.decidedAt : data.decidedAt, zone);
  if (!decided || !Number.isFinite(data.paidAmount) || !('applied' in data ? data.applied.name : data.toNumber)?.trim()) throw new Error('Incomplete decision');
  doc.documentElement.lang = 'ru';
  doc.title = `Корректировка платежа ${number(data.paymentNumber, data.paymentId)}`;
  const style = doc.createElement('style');
  style.textContent = `
    @page { size: A4; margin: 18mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 15px/1.45 Arial, sans-serif; color: #172536; overflow-wrap: anywhere; }
    main { max-width: 680px; padding: 28px; margin: 0 auto; }
    h1 { margin: 0 0 26px; font-size: 26px; line-height: 1.2; }
    p { margin: 0; color: #42536a; }
    dl { display: grid; grid-template-columns: 40% 60%; margin: 0 0 24px; border-top: 2px solid #203b60; }
    dt, dd { margin: 0; padding: 11px 0; border-bottom: 1px solid #c7d2de; }
    dt { padding-right: 14px; color: #42536a; }
    dd:first-of-type { font-weight: bold; font-size: 18px; }
    @media screen and (max-width: 460px) {
      main { padding: 16px; }
      h1 { font-size: 21px; margin-bottom: 16px; }
      dl { display: block; margin-bottom: 16px; }
      dt { font-size: 13px; border: none; padding: 8px 0 0; }
      dd { padding: 0 0 8px; }
    }
    @media print { main { padding: 0; } }
  `;
  doc.head.append(style);
  const main = doc.createElement('main');
  const append = (parent: HTMLElement, tag: string, text: string) => {
    const element = doc.createElement(tag);
    element.textContent = text;
    parent.append(element);
  };
  append(main, 'h1', service ? 'Согласованная замена услуги' : 'Согласованная замена договора');
  const fields = doc.createElement('dl');
  main.append(fields);
  for (const [label, value] of [
    ...('applied' in data ? [
      ['Новая услуга', data.applied.name],
      ['Прежняя услуга', data.applied.previousName || 'Не указана'],
      ['Счёт', data.account || '—'],
    ] : [
      ['Новый договор', `№ ${data.toNumber}`],
      ['Прежний договор', data.fromNumber ? `№ ${data.fromNumber}` : 'Без договора'],
      ['Счёт', number(data.invoiceNumber, data.invoicePaymentId)],
    ]),
    ['Платёж', number(data.paymentNumber, data.paymentId)],
    ['Сумма платежа', formatCurrencySmart(data.paidAmount, { alwaysCents: true }).full],
    ['Согласовано', `${decided} (${zone})`],
  ]) {
    append(fields, 'dt', label);
    append(fields, 'dd', value);
  }
  append(main, 'p', 'Лист корректировки к проведённому платежу. Исходный платёж и сумма оплаты сохранены.');
  doc.body.replaceChildren(main);
}

export function PrintApprovedCorrection({ invoiceId, paymentId, decision, timeZoneId }: {
  invoiceId?: number;
  paymentId: number;
  decision: NonNullable<InvoiceDocumentLink['approvedContractChange'] | InvoiceDocumentLink['serviceCorrection']>;
  timeZoneId?: string | null;
}) {
  const owner = useDocumentDeliveryOwner(JSON.stringify([invoiceId, paymentId, decision, timeZoneId]));
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [owner.scope]);

  async function print() {
    const operation = owner.begin('print');
    if (!operation) return;
    setError('');
    const read = new AbortController();
    pending.current = read;
    let popup: Window | null = null;
    try {
      popup = window.open('', '_blank', 'width=860,height=780');
      if (!popup) {
        setError('Разрешите всплывающие окна для печати.');
        return;
      }
      popup.opener = null;
      const page = popup.document;
      page.title = 'Подготовка корректировки';
      page.body.textContent = 'Проверяем согласованную замену…';
      const data = 'revision' in decision
        ? await apiService.getPaymentServicePrint(paymentId, decision.revision, read.signal)
        : await apiService.getPaymentContractPrint(invoiceId!, paymentId, read.signal);
      if (popup.closed || popup.document !== page) return;
      if (!operation.isCurrent() || read.signal.aborted) {
        popup.close();
        return;
      }
      if (data.paymentId !== paymentId) throw new Error('Unexpected payment');
      if ('applied' in data) {
        if (!('revision' in decision) || data.applied.paymentId !== paymentId || data.applied.revision !== decision.revision
          || data.applied.serviceId !== decision.serviceId || data.applied.name !== decision.name
          || data.applied.previousId !== decision.previousId || data.applied.previousName !== decision.previousName
          || Date.parse(data.applied.decidedAt) !== Date.parse(decision.decidedAt)) throw new Error('Stale service');
      } else if ('revision' in decision || data.invoicePaymentId !== invoiceId
        || data.fromNumber !== decision.fromNumber || data.toNumber !== decision.toNumber
        || Date.parse(data.decidedAt) !== Date.parse(decision.decidedAt)) throw new Error('Stale decision');
      paymentCorrectionSheet(page, data, timeZoneId || 'UTC');
      popup.focus();
      popup.print();
    } catch {
      popup?.close();
      if (operation.isCurrent() && !read.signal.aborted) setError('Не удалось подготовить корректировку. Обновите связи и проверьте права на экспорт.');
    } finally {
      if (pending.current === read) pending.current = null;
      operation.finish();
    }
  }

  return <>
    <button type="button" className="mt-1 inline-flex min-h-9 items-center gap-1 rounded text-left font-medium text-blue-800 hover:underline focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
      disabled={owner.busy} onClick={() => void print()}>
      <Printer aria-hidden="true" size={14} />
      {owner.busy ? 'Готовим корректировку…' : 'revision' in decision ? 'Печать замены услуги' : 'Печать корректировки'}
    </button>
    {error && <p role="alert" className="text-rose-800">{error}</p>}
  </>;
}
