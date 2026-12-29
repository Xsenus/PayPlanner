import { useState } from 'react';
import { normalizeContactPhone } from '../../utils/contactDuplicates';
import type { CallEvent } from './calls';
import type { PilotContact } from './CallerCard';

const consultation = { name: 'Консультации', stages: ['Первичное обращение', 'Назначена встреча'] };
const lines = [
  { connection: 'office', number: '+70000002001', name: 'Офис',
    funnels: [consultation, { name: 'Сопровождение', stages: ['Изучение запроса', 'Сбор документов'] }] },
  { connection: 'branch', number: '+70000002002', name: 'Филиал',
    funnels: [consultation, { name: 'Выезды', stages: ['Согласование адреса', 'Запланирован выезд'] }] },
];
const owners = ['Анна', 'Максим'];
const keyOf = (call: CallEvent) => JSON.stringify([call.connection, call.callId]);
const sourceOf = (call: CallEvent) => JSON.stringify([keyOf(call), call.phone, call.owner, call.direction, call.phase]);
const lineOf = (call: CallEvent) => lines.find(line => line.connection === call.connection);

type Draft = { contactId: string; funnel: string; stage: string; owner: string };
type Ticket = Draft & { id: number; source: string; closed: boolean };
type Decision = Draft | number | null;
type Book = { handled: Record<string, number | null>; tickets: Ticket[] };

function decide(book: Book, call: CallEvent, decision: Decision): Book {
  const key = keyOf(call);
  if (key in book.handled) return book;
  if (decision === null) return { ...book, handled: { ...book.handled, [key]: null } };
  if (typeof decision === 'number') {
    const tickets = book.tickets.map(item => item.id === decision ? { ...item, closed: false } : item);
    return { tickets, handled: { ...book.handled, [key]: decision } };
  }
  const id = book.tickets.length + 1;
  const ticket = { ...decision, id, source: sourceOf(call), closed: false };
  return { tickets: [...book.tickets, ticket], handled: { ...book.handled, [key]: id } };
}

function matchingContacts(call: CallEvent, contacts: PilotContact[]) {
  const number = normalizeContactPhone(call.phone);
  return number ? contacts.filter(item => item.phones.some(phone => normalizeContactPhone(phone) === number)) : [];
}

export function Intake({ calls, contacts, canRead }: {
  calls: CallEvent[];
  contacts: PilotContact[];
  canRead: boolean;
}) {
  const [book, setBook] = useState<Book>({ handled: {}, tickets: [] });
  const [selected, setSelected] = useState('');
  if (!canRead) return <section aria-label="Неразобранное"><p className="notice">Нет доступа к заявкам.</p></section>;

  const ready = Array.from(new Map(calls.map(call => [keyOf(call), call] as const)).values()).filter(call =>
    call.final && (call.phase === 'ended' || (call.direction === 'incoming' && call.phase === 'missed')));
  const queue = ready.filter(call => !(keyOf(call) in book.handled));
  const sources = new Map(ready.map(call => [sourceOf(call), call]));
  const totals = new Map<number | null, number>();
  for (const call of ready) {
    const id = book.handled[keyOf(call)];
    if (id !== undefined) totals.set(id, (totals.get(id) ?? 0) + 1);
  }
  const current = queue.find(call => keyOf(call) === selected) ?? queue[0];
  // Keep decisions across retries, but derive every visible identity from the current snapshot.
  const visible = book.tickets.flatMap(ticket => {
    const source = sources.get(ticket.source);
    const contact = source && matchingContacts(source, contacts).find(item => item.id === ticket.contactId);
    return source && contact ? [{ ticket, contact, line: lineOf(source) }] : [];
  });

  return (
    <section className="stack" aria-label="Неразобранное">
      <div className="row"><h2>Неразобранное</h2><span className="tag">{queue.length}</span></div>
      <p className="muted">Завершённые звонки и пропущенные входящие. Учебные заявки хранятся до перезагрузки страницы. Дела не создаются.</p>
      {current ? (
        <>
          <label className="stack">Звонок для разбора
            <select value={keyOf(current)} onChange={event => setSelected(event.target.value)}>
              {queue.map(call => (
                <option key={keyOf(call)} value={keyOf(call)}>
                  {call.phase === 'missed' ? 'Пропущенный' : call.direction === 'incoming' ? 'Входящий' : 'Исходящий'}
                  {' · '}{call.phone} · {lineOf(call)?.name ?? 'Неизвестная линия'} · {call.callId}
                </option>
              ))}
            </select>
          </label>
          <Review key={JSON.stringify([current, contacts, visible.map(({ ticket }) => [ticket.id, ticket.closed])])}
            call={current} matches={matchingContacts(current, contacts)}
            tickets={visible.map(item => item.ticket)} onDecide={choice => setBook(prev => decide(prev, current, choice))} />
        </>
      ) : <p className="muted">Нет звонков для разбора.</p>}
      <p className="muted" aria-live="polite">Отклонено звонков · {totals.get(null) ?? 0}</p>
      <h3>Учебные заявки · {visible.length}</h3>
      {visible.map(({ ticket, contact, line }) => (
        <article className="stack" key={ticket.id} aria-label={`Заявка №${ticket.id}`}>
          <div className="row">
            <strong>№{ticket.id} · {contact.name}</strong>
            <span className="tag">{ticket.closed ? 'Закрыта' : 'Открыта'}</span>
          </div>
          <p>{line?.number} · {ticket.funnel} · {ticket.stage} · {ticket.owner}</p>
          <p className="muted">Звонков · {totals.get(ticket.id) ?? 0}</p>
          {!ticket.closed && (
            <button type="button" onClick={() => setBook(prev => ({
              ...prev, tickets: prev.tickets.map(item => item.id === ticket.id ? { ...item, closed: true } : item),
            }))}>Закрыть заявку №{ticket.id}</button>
          )}
        </article>
      ))}
    </section>
  );
}

type ReviewProps = { call: CallEvent; matches: PilotContact[]; tickets: Ticket[]; onDecide: (choice: Decision) => void };

function Review({ call, matches, tickets, onDecide }: ReviewProps) {
  const [selected, setSelected] = useState('');
  const contact = matches.length === 1 ? matches[0] : matches.find(item => item.id === selected);
  const line = lineOf(call);
  return (
    <div className="stack">
      {line ? <strong>{line.name} · {line.number}</strong> : <p className="notice">Для линии не настроена воронка.</p>}
      {!matches.length && <p className="notice">Номер не найден. Выберите этот звонок в истории. Создайте контакт в карточке звонка выше.</p>}
      {matches.length > 1 && (
        <label className="stack">Контакт для заявки
          <select value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Уточните, кто звонил</option>
            {matches.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
          </select>
        </label>
      )}
      {contact && line && (
        <Assignment key={contact.id} line={line} contact={contact} owner={call.owner}
          existing={tickets.filter(item => item.contactId === contact.id)} onDecide={onDecide} />
      )}
      <button type="button" onClick={() => onDecide(null)}>Отклонить</button>
    </div>
  );
}

function Assignment({ line, contact, owner, existing, onDecide }: {
  line: typeof lines[number];
  contact: PilotContact;
  owner: string | null;
  existing: Ticket[];
  onDecide: ReviewProps['onDecide'];
}) {
  const [target, setTarget] = useState('');
  const [funnelName, setFunnelName] = useState('');
  const [stage, setStage] = useState('');
  const [assignee, setAssignee] = useState(owner && owners.includes(owner) ? owner : '');
  const ticket = existing.find(item => String(item.id) === target);
  const funnel = line.funnels.find(item => item.name === funnelName);
  const valid = funnel?.stages.includes(stage) && owners.includes(assignee);
  return (
    <div className="stack">
      <strong>{contact.name}</strong>
      {existing.length > 0 && (
        <label className="stack">Заявка контакта
          <select value={target} onChange={event => setTarget(event.target.value)}>
            <option value="">Новая заявка</option>
            {existing.map(item => (
              <option key={item.id} value={item.id}>№{item.id} · {item.funnel} · {item.closed ? 'Закрыта' : 'Открыта'}</option>
            ))}
          </select>
        </label>
      )}
      {ticket ? (
        <button type="button" className="primary" onClick={() => onDecide(ticket.id)}>
          {ticket.closed ? 'Возобновить и связать' : 'Связать с существующей'}
        </button>
      ) : (
        <>
          <div className="row">
            <label className="stack">Воронка
              <select value={funnelName} onChange={event => { setFunnelName(event.target.value); setStage(''); }}>
                <option value="">Выберите воронку</option>
                {line.funnels.map(item => <option key={item.name}>{item.name}</option>)}
              </select>
            </label>
            <label className="stack">Этап
              <select value={stage} disabled={!funnel} onChange={event => setStage(event.target.value)}>
                <option value="">Выберите этап</option>
                {funnel?.stages.map(item => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label className="stack">Ответственный
              <select value={assignee} onChange={event => setAssignee(event.target.value)}>
                <option value="">Выберите сотрудника</option>
                {owners.map(item => <option key={item}>{item}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="primary" disabled={!valid} onClick={() => {
            if (valid) onDecide({ contactId: contact.id, funnel: funnelName, stage, owner: assignee });
          }}>Принять</button>
        </>
      )}
    </div>
  );
}
