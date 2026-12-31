import { useEffect, useState } from 'react';

import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import type {
  SalesRequestClientCaseOption,
  SalesRequestClientOption,
  SalesRequestCreateInput,
  SalesRequestSource,
  SalesRequestType,
} from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';
import { formatDateInTimeZone } from '../../utils/timeZoneDate';
import { CONTRACT_MODE_LABELS, SOURCE_LABELS, TYPE_LABELS } from './salesRequestLabels';

const CASE_STATUS: Record<string, string> = {
  Open: 'В работе', OnHold: 'Приостановлено', Closed: 'Закрыто', Lost: 'Проиграно',
};
const field = 'min-w-0 rounded-lg border border-slate-300 px-2 py-1';
const link = 'text-blue-700 underline disabled:opacity-50';

function ClientSearch({ query, onQuery, onSelect }: {
  query: string;
  onQuery: (value: string) => void;
  onSelect: (client: SalesRequestClientOption) => void;
}) {
  const [retry, setRetry] = useState(0);
  const [options, setOptions] = useState<SalesRequestClientOption[] | null>(null);
  const [error, setError] = useState('');
  const text = query.trim();

  useEffect(() => {
    setOptions(null);
    setError('');
    if (text.length < 2) return;
    let active = true;
    const handle = window.setTimeout(() => {
      void apiService.searchSalesRequestClients(text)
        .then((items) => { if (active) setOptions(items); })
        .catch((cause) => { if (active) setError(extractDisplayErrorMessage(cause, 'Не удалось найти клиентов.')); });
    }, 250);
    return () => { active = false; window.clearTimeout(handle); };
  }, [text, retry]);

  return (
    <div className="space-y-1">
      <input aria-label="Поиск клиента" placeholder="Клиент: ФИО, телефон или email" value={query}
        onChange={(event) => onQuery(event.target.value)} className={field + ' w-full'} />
      {error ? (
        <p role="alert" className="text-rose-700">
          {error} <button type="button" className={link} onClick={() => setRetry((value) => value + 1)}>Повторить поиск</button>
        </p>
      ) : text.length >= 2 && !options?.length ? (
        <p role="status" className="text-slate-600">{options ? 'Клиенты не найдены.' : 'Ищем клиентов…'}</p>
      ) : null}
      {options?.length ? (
        <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
          {options.map((option) => (
            <li key={option.id}>
              <button type="button" className="flex w-full flex-wrap items-baseline gap-x-2 px-2 py-1 text-left hover:bg-slate-50 [overflow-wrap:anywhere]" onClick={() => onSelect(option)}>
                {option.name}
                <span className="text-xs text-slate-600">{option.phone} {option.email} · №{option.id}</span>
                <span className="text-xs text-slate-600">дел: {option.casesCount}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ClientCases({ client, caseId, onSelect, timeZoneId }: {
  client: SalesRequestClientOption;
  caseId: number | null;
  onSelect: (value: number | null) => void;
  timeZoneId: string;
}) {
  const [items, setItems] = useState<SalesRequestClientCaseOption[]>([]);
  const [page, setPage] = useState({ skip: 0 });
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void apiService.getSalesRequestClientCases(client.id, page.skip, 20).then((result) => {
      if (!active) return;
      setItems((previous) => page.skip === 0 ? result.items : [...previous, ...result.items]);
      setHasMore(result.hasMore);
    }).catch((cause) => {
      if (active) setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить дела клиента.'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client.id, page]);

  return (
    <fieldset className="min-w-0 space-y-1" data-testid="sales-request-cases">
      <legend className="font-medium">У клиента дел: {client.casesCount} — по какому обращение?</legend>
      <label className="flex items-center gap-2">
        <input type="radio" name="request-case" checked={caseId === null} onChange={() => onSelect(null)} />
        Новое обращение
      </label>
      <div className="max-h-52 divide-y divide-slate-100 overflow-y-auto">
        {items.map((item) => (
          <label key={item.id} className="flex items-start gap-2 py-1 hover:bg-slate-50">
            <input type="radio" className="mt-1" name="request-case" checked={caseId === item.id} onChange={() => onSelect(item.id)} />
            <span className="[overflow-wrap:anywhere]">
              №{item.caseNumber} {item.title}
              <span className="block text-xs text-slate-600">
                {CASE_STATUS[item.status] ?? item.status}{item.lawyerName ? ` · юрист ${item.lawyerName}` : ''} · договор: {CONTRACT_MODE_LABELS[item.contractMode] ?? item.contractMode}
                {item.lastActivityAt ? ` · последнее действие ${formatDateInTimeZone(item.lastActivityAt, timeZoneId)}` : ''}
              </span>
            </span>
          </label>
        ))}
      </div>
      {loading ? <p role="status" className="text-slate-600">Загружаем дела…</p> : error ? (
        <p role="alert" className="text-rose-700">
          {error} <button type="button" className={link} onClick={() => setPage({ skip: page.skip })}>Повторить загрузку дел</button>
        </p>
      ) : hasMore ? (
        <button type="button" className={link} onClick={() => setPage({ skip: items.length })}>Показать ещё дела</button>
      ) : !items.length ? <p className="text-slate-600">Дел не найдено.</p> : null}
    </fieldset>
  );
}

interface Props {
  currentUserId: number | null;
  busy: boolean;
  assignees: TaskJournalAssignee[];
  timeZoneId: string;
  onSubmit: (input: SalesRequestCreateInput) => void;
  onCancel: () => void;
}

export function SalesRequestCreateForm({ currentUserId, busy, assignees, timeZoneId, onSubmit, onCancel }: Props) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [client, setClient] = useState<SalesRequestClientOption | null>(null);
  const [caseId, setCaseId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [newClient, setNewClient] = useState({ name: '', phone: '', email: '' });
  const [source, setSource] = useState<SalesRequestSource | ''>('');
  const [type, setType] = useState<SalesRequestType | ''>('');
  const [responsible, setResponsible] = useState('');
  const [summary, setSummary] = useState('');
  const [comment, setComment] = useState('');
  const [amount, setAmount] = useState('');
  const currentEmployee = assignees.find(item => item.id === currentUserId)?.name;
  const ready = source && summary.trim() && (client || (adding && newClient.name.trim() && newClient.phone.trim()));

  const startNewClient = () => {
    const text = query.trim();
    if (!newClient.name && !newClient.phone && !newClient.email) {
      const key = text.includes('@') ? 'email' : /^\+?[\d\s()-]+$/.test(text) ? 'phone' : 'name';
      setNewClient({ ...newClient, [key]: text });
    }
    setAdding(true);
  };

  const submit = () => {
    if (!ready || !source || busy) return;
    const value = amount.trim() === '' ? undefined : Number(amount.replace(',', '.'));
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1_000_000_000_000)) {
      toast.error('Укажите сумму от 0 до 1 000 000 000 000.', 'Заявки');
      return;
    }
    onSubmit({
      source,
      ...(client ? { clientId: client.id, clientCaseId: caseId ?? undefined } : {
        newClientName: newClient.name.trim(), newClientPhone: newClient.phone.trim(), newClientEmail: newClient.email.trim() || undefined,
      }),
      summary: summary.trim(),
      amount: value,
      comment: comment.trim() || undefined,
      ...(type ? { type } : {}),
      ...(responsible ? { responsibleUserId: Number(responsible) } : {}),
    });
  };

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3 text-sm" data-testid="sales-request-create">
      <h2 className="text-base font-semibold text-slate-900">Новая заявка</h2>
      {client ? (
        <div className="space-y-2">
          <p className="[overflow-wrap:anywhere]">
            Клиент: <b>{client.name}</b> · {client.phone} {client.email} · №{client.id}{' '}
            <button type="button" className={link} onClick={() => { setClient(null); setCaseId(null); }}>изменить</button>
          </p>
          {client.casesCount > 0 ? <ClientCases client={client} caseId={caseId} onSelect={setCaseId} timeZoneId={timeZoneId} /> : null}
        </div>
      ) : adding ? (
        <div className="space-y-1">
          <div className="grid gap-2 md:grid-cols-3">
            <input aria-label="ФИО нового клиента" placeholder="ФИО" value={newClient.name} onChange={(event) => setNewClient({ ...newClient, name: event.target.value })} className={field} />
            <input aria-label="Телефон нового клиента" placeholder="Телефон" type="tel" value={newClient.phone} onChange={(event) => setNewClient({ ...newClient, phone: event.target.value })} className={field} />
            <input aria-label="Email нового клиента" placeholder="Email (необязательно)" type="email" value={newClient.email} onChange={(event) => setNewClient({ ...newClient, email: event.target.value })} className={field} />
          </div>
          <button type="button" className={link} onClick={() => { setQuery(newClient.phone.trim() || newClient.name.trim() || query); setAdding(false); }}>Вернуться к поиску клиента</button>
        </div>
      ) : (
        <div className="space-y-1">
          <ClientSearch query={query} onQuery={setQuery} onSelect={setClient} />
          <button type="button" className={link} onClick={startNewClient}>+ Добавить нового</button>
        </div>
      )}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <label className="flex flex-col gap-1">Источник
          <select aria-label="Источник заявки" value={source} onChange={(event) => setSource(event.target.value as SalesRequestSource | '')} className={field}>
            <option value="">Выберите</option>
            {Object.entries(SOURCE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Тип
          <select aria-label="Тип заявки" value={type} onChange={(event) => setType(event.target.value as SalesRequestType | '')} className={field}>
            <option value="">Определить автоматически</option>
            {Object.entries(TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Ответственный
          <select aria-label="Ответственный по заявке" value={responsible} onChange={(event) => setResponsible(event.target.value)} className={field}>
            <option value="">Текущий сотрудник{currentEmployee ? ' · ' + currentEmployee : ''}</option>
            {assignees.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">Сумма, ₽
          <input aria-label="Сумма заявки" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} className={field} />
        </label>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        <label className="flex flex-col gap-1">Суть запроса
          <textarea aria-label="Суть запроса" rows={3} maxLength={4000} value={summary} onChange={(event) => setSummary(event.target.value)} className={field} />
        </label>
        <label className="flex flex-col gap-1">Комментарий
          <textarea aria-label="Комментарий к заявке" rows={3} maxLength={2000} value={comment} onChange={(event) => setComment(event.target.value)} className={field} />
        </label>
      </div>
      <div className="flex gap-2">
        <button type="button" disabled={!ready || busy} onClick={submit} className="rounded-lg bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50">Сохранить</button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-3 py-1.5">Отмена</button>
      </div>
    </fieldset>
  );
}
