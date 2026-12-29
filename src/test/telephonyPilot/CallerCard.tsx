import { useState } from 'react';
import { normalizeContactPhone } from '../../utils/contactDuplicates';
import type { CallEvent } from './calls';

export type PilotContact = { id: string; name: string; phones: string[] };

type Props = {
  call: CallEvent;
  contacts: PilotContact[];
  onCreate: (name: string, phone: string) => void;
  canRead: boolean;
  canPlay: boolean;
  expired: boolean;
};

const phaseNames: Record<CallEvent['phase'], string> = {
  ringing: 'Идёт вызов',
  answered: 'Идёт разговор',
  missed: 'Пропущен',
  ended: 'Завершён',
  failed: 'Не удалось соединить',
};

export function CallerCard({ call, contacts, onCreate, canRead, canPlay, expired }: Props) {
  if (!canRead) {
    return <section aria-label="Карточка звонка"><p className="notice">Нет доступа к карточке звонка.</p></section>;
  }
  const phoneKey = normalizeContactPhone(call.phone);
  const matches = phoneKey
    ? contacts.filter(contact => contact.phones.some(phone => normalizeContactPhone(phone) === phoneKey))
    : [];
  const pending = !call.final && call.phase !== 'ringing' && call.phase !== 'answered';
  const scope = JSON.stringify([call.connection, call.callId, call.owner, call.phone, canPlay, expired]);

  return (
    <section aria-label="Карточка звонка" className="stack">
      <div className="row" aria-live="polite">
        <h2>{call.direction === 'incoming' ? 'Входящий звонок' : 'Исходящий звонок'}</h2>
        <span className="tag">{pending ? 'Ожидаем итог звонка' : phaseNames[call.phase]}</span>
      </div>
      {phoneKey ? (
        <>
          <strong>{call.phone}</strong>
          <ContactChoice key={JSON.stringify([scope, matches.map(item => item.id)])}
            matches={matches} phoneKey={phoneKey} onCreate={name => onCreate(name, call.phone)} />
        </>
      ) : <p className="muted">Номер не определён.</p>}
      <div className="stack">
        <h3>Запись разговора</h3>
        {call.phase !== 'ended' || !call.final ? <p className="muted">Для этого звонка записи нет.</p>
          : !canPlay ? <p className="notice">Нет прав на прослушивание записи.</p>
          : expired ? <p className="notice">Срок доступа к записи истёк.</p>
          : <RecordingCheck key={scope} />}
      </div>
    </section>
  );
}

function ContactChoice({ matches, phoneKey, onCreate }: {
  matches: PilotContact[];
  phoneKey: string;
  onCreate: (name: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const contact = matches.length === 1 ? matches[0] : matches.find(item => item.id === selected);
  const otherPhones = contact?.phones.filter(phone => normalizeContactPhone(phone) !== phoneKey) ?? [];

  if (matches.length === 0) {
    return (
      <form className="stack" onSubmit={event => {
        event.preventDefault();
        if (submitted || !name.trim()) return;
        setSubmitted(true);
        onCreate(name.trim());
      }}>
        <p className="muted">В доступных контактах нет этого номера.</p>
        <label className="stack">Имя контакта
          <input value={name} onChange={event => setName(event.target.value)} disabled={submitted}
            autoComplete="off" maxLength={120} required />
        </label>
        <button className="primary" type="submit" disabled={!name.trim() || submitted}>Создать учебный контакт</button>
      </form>
    );
  }

  return (
    <div className="stack">
      {matches.length > 1 && (
        <>
          <p className="notice">Номер указан у нескольких контактов. Выберите нужную карточку.</p>
          <label className="stack">Выберите контакт
            <select value={selected} onChange={event => setSelected(event.target.value)}>
              <option value="">Без выбора</option>
              {matches.map((item, index) => (
                <option key={item.id} value={item.id}>{item.name} · карточка {index + 1}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {contact && (
        <div className="stack" aria-live="polite">
          <h3>{contact.name}</h3>
          {otherPhones.length > 0 && <p className="muted">Другие номера · {otherPhones.join(' · ')}</p>}
        </div>
      )}
    </div>
  );
}

function RecordingCheck() {
  const [checked, setChecked] = useState(false);
  return checked
    ? <p role="status" className="notice">Доступ подтверждён. В учебном режиме звук не воспроизводится.</p>
    : <button type="button" onClick={() => setChecked(true)}>Проверить доступ к записи</button>;
}
