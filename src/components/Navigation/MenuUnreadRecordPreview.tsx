import { useEffect, useState } from 'react';
import { apiService } from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import type { Invoice, PaymentStatus } from '../../types';
import type { TaskJournalItem, TaskJournalStatus } from '../../utils/taskJournalStore';
import { toDateInputValue } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

export type MenuUnreadPreviewSection = 'tasks' | 'invoices';

interface Props {
  section: MenuUnreadPreviewSection;
  id: number;
  onOpen: () => void;
  onMarkRead?: () => void;
  markingRead?: boolean;
  disabled: boolean;
}

type Preview =
  | { section: 'tasks'; record: TaskJournalItem }
  | { section: 'invoices'; record: Invoice };
type Result = { preview: Preview } | { error: string };

const TASK_STATUS_LABELS: Record<TaskJournalStatus, string> = {
  new: 'Новая',
  inProgress: 'В работе',
  waiting: 'Ожидает',
  onApproval: 'На согласовании',
  approved: 'Согласовано',
  revision: 'На доработке',
  overdueApproval: 'Просрочено на согласовании',
  done: 'Готово',
  cancelled: 'Отменена',
};

const INVOICE_STATUS_LABELS: Record<PaymentStatus, string> = {
  Pending: 'Создан',
  Completed: 'Оплачен',
  Overdue: 'Просрочен',
  Cancelled: 'Отменён',
  Processing: 'Частично оплачен',
};

function getPreviewContent(preview: Preview) {
  if (preview.section === 'tasks') {
    const task = preview.record;
    return {
      title: task.title,
      description: task.description,
      fields: [
        { title: 'Объект', value: task.objectName },
        { title: 'Исполнитель', value: task.assigneeName },
        { title: 'Срок', value: formatDateTimeInTimeZone(task.dueAt) },
        { title: 'Статус', value: TASK_STATUS_LABELS[task.status] },
      ],
    };
  }

  const invoice = preview.record;
  const invoiceDate = toDateInputValue(invoice.date).split('-').reverse().join('.');
  return {
    title: 'Счёт №' + invoice.number,
    description: invoice.description,
    fields: [
      { title: 'Контрагент', value: invoice.counterpartyName || invoice.legalEntityName || invoice.expenseLegalEntityName
        || invoice.clientName || invoice.expenseClientName },
      { title: 'Дата счёта', value: invoiceDate },
      { title: 'Сумма', value: formatCurrencySmart(invoice.amount).full },
      { title: 'Статус', value: invoice.paymentStatusName || INVOICE_STATUS_LABELS[invoice.status] },
    ],
  };
}

async function loadPreview(section: MenuUnreadPreviewSection, id: number, signal: AbortSignal): Promise<Preview> {
  if (section === 'tasks') {
    const record = await apiService.getTaskJournalItem(id, { signal, cache: 'no-store' });
    return { section, record };
  }
  const record = await apiService.getInvoice(id, { signal });
  return { section, record };
}

export function MenuUnreadRecordPreview({ section, id, onOpen, onMarkRead, markingRead, disabled }: Props) {
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const owner = captureAuthSessionIdentity();
    const current = () => !request.signal.aborted && isAuthSessionIdentityCurrent(owner);
    loadPreview(section, id, request.signal)
      .then((preview) => {
        if (!current()) return;
        if (preview.record.id !== id) throw new Error('Unexpected preview record');
        setResult({ preview });
      })
      .catch(() => {
        if (current()) setResult({ error: 'Не удалось загрузить предпросмотр. Запись могла стать недоступной. Обновите список.' });
      });
    return () => request.abort();
  }, [section, id]);

  return (
    <section aria-label="Предпросмотр" className="min-w-0 rounded-md border border-slate-200 bg-white p-3">
      <h3 className="text-sm font-semibold text-slate-700">Предпросмотр</h3>
      {!result ? <p role="status" className="mt-2 text-sm text-slate-600">Загрузка предпросмотра…</p> : null}
      {result && 'error' in result ? <p role="alert" className="mt-2 text-sm text-rose-700">{result.error}</p> : null}
      {result && 'preview' in result ? <>
        <PreviewContent preview={result.preview} />
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={onOpen} disabled={disabled}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Открыть карточку
          </button>
          {section === 'tasks' && onMarkRead ? (
            <button type="button" onClick={onMarkRead} disabled={disabled}
              className="rounded-md border border-blue-600 px-3 py-1.5 text-sm font-medium text-blue-800 hover:bg-blue-50 disabled:opacity-50">
              {markingRead ? 'Отмечаем…' : 'Прочитано'}
            </button>
          ) : null}
        </div>
      </> : null}
    </section>
  );
}

function PreviewContent({ preview }: { preview: Preview }) {
  const { title, description, fields } = getPreviewContent(preview);
  return (
    <>
      <h4 className="mt-2 break-words text-base font-semibold text-slate-900">{title}</h4>
      <dl className="mt-3 grid gap-x-3 gap-y-2 text-sm sm:grid-cols-2">
        {fields.map((field) => field.value ? (
          <div key={field.title} className="min-w-0">
            <dt className="text-slate-600">{field.title}</dt>
            <dd className="break-words font-medium text-slate-900">{field.value}</dd>
          </div>
        ) : null)}
      </dl>
      {description ? <p className="mt-3 max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-sm text-slate-700">{description}</p> : null}
    </>
  );
}
