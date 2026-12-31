import { useRef, useState } from 'react';
import { applyCall, emptyCalls, type CallEvent } from './calls';
import { CallerCard, type PilotContact } from './CallerCard';
import { Dialer } from './Dialer';
import { Intake } from './Intake';

const samples = [
  { number: '+70000001001', label: 'Личный номер' },
  { number: '+70000001002', label: 'Общий номер' },
  { number: '+70000001003', label: 'Новый номер' },
];
const book: PilotContact[] = [
  { id: '1', name: 'Мария Лесная', phones: ['8 (000) 000-10-01', samples[1].number] },
  { id: '2', name: 'Борис Речной', phones: [samples[1].number] },
];
const phases = {
  ringing: 'Вызов', answered: 'Разговор', ended: 'Завершён', missed: 'Пропущен', failed: 'Сбой или отказ',
};

function callKey(call: Pick<CallEvent, 'connection' | 'callId'>) {
  return JSON.stringify([call.connection, call.callId]);
}

export function CallDesk() {
  const [state, setState] = useState(emptyCalls);
  const [selection, select] = useState('');
  const [contacts, setContacts] = useState(book);
  const [phone, setPhone] = useState(samples[0].number);
  const [connection, setConnection] = useState('office');
  const [owner, setOwner] = useState('Анна');
  const [canRead, allowRead] = useState(true);
  const [canPlay, allowPlay] = useState(true);
  const [expired, expire] = useState(false);
  const counter = useRef(0);
  const selected = state.calls.find(call => callKey(call) === selection);
  const full = state.calls.length >= 50;

  function receive(call: CallEvent) {
    setState(previous => applyCall(previous, call));
    select(callKey(call));
  }

  function incoming() {
    if (!canRead || full) return;
    receive({
      connection, callId: 'in-' + ++counter.current, sequence: 1,
      direction: 'incoming', phase: 'ringing', final: false, phone, owner: owner || null,
    });
  }

  return <main className="stack">
    <header className="stack">
      <span className="tag">PayPlanner · Учебный режим</span>
      <h1>Звонки и обращения</h1>
      <p className="muted">Все номера вымышлены. Звонки, записи и задания имитируются в браузере.
        Данные исчезнут при перезагрузке. Не вводите реальные имена.</p>
    </header>

    <section className="panel stack" aria-label="Условия проверки">
      <div className="row">
        <label><input type="checkbox" checked={canRead} onChange={e => allowRead(e.target.checked)} />Доступ к журналу</label>
        <label><input type="checkbox" checked={canPlay} onChange={e => allowPlay(e.target.checked)} />Доступ к записям</label>
        <label><input type="checkbox" checked={expired} onChange={e => expire(e.target.checked)} />Срок ссылки истёк</label>
      </div>
      {canRead && <>
      <div className="row">
        <label>Учебный абонент
          <select value={phone} onChange={e => setPhone(e.target.value)}>
            {samples.map(({ number, label }) => <option key={number} value={number}>{label} · {number}</option>)}
          </select>
        </label>
        <label>Входящая линия
          <select value={connection} onChange={e => setConnection(e.target.value)}>
            <option value="office">Офис · +70000002001</option>
            <option value="branch">Филиал · +70000002002</option>
          </select>
        </label>
        <label>Кому направить
          <select value={owner} onChange={e => setOwner(e.target.value)}>
            <option>Анна</option><option>Максим</option><option value="">Без назначения</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button type="button" className="primary" onClick={incoming} disabled={full}>Показать входящий звонок</button>
        <small>{full ? 'В журнале 50 звонков. Для нового примера перезагрузите страницу.' : 'Номер и сотрудник закрепляются в начале вызова.'}</small>
      </div>
      </>}
    </section>

    {canRead ? <div className="columns">
      <div className="stack">
        <div className="panel stack" aria-live="polite">
          {selected && selected.phase !== 'failed' ? <>
            <div className="row muted">
              <span>{selected.connection === 'office' ? 'Офис' : 'Филиал'} · {selected.owner ?? 'Без назначения'}</span>
            </div>
            <CallerCard call={selected} contacts={contacts} canRead={canRead} canPlay={canPlay} expired={expired}
              onCreate={(name, number) => setContacts(items => [...items, { id: String(items.length + 1), name, phones: [number] }])} />
            {selected.direction === 'incoming' && !selected.final && <div className="row">
              {selected.phase === 'answered'
                ? <button onClick={() => receive({ ...selected, phase: 'ended', sequence: 4, final: true })}>Завершить разговор</button>
                : <>
                  <button className="primary" onClick={() => receive({ ...selected, phase: 'answered', sequence: 3 })}>Ответить</button>
                  {selected.phase === 'ringing' && <button onClick={() => receive({ ...selected, phase: 'missed', sequence: 2 })}>Нет ответа на одной линии</button>}
                  <button onClick={() => receive({ ...selected, phase: 'missed', sequence: 4, final: true })}>Подтвердить пропущенный</button>
                </>}
            </div>}
            {selected.phase === 'missed' && !selected.final && <small>Другая линия ещё может ответить. Задача пока не нужна.</small>}
            {selected.phase === 'missed' && selected.final && !selected.owner &&
              <p className="notice">Нет ответственного. Задача не создана.</p>}
            <button onClick={() => receive({ ...selected })}>Повторить последнее событие</button>
            {selected.final && !full && <button onClick={() => {
              setPhone(selected.phone);
              document.getElementById('outgoing')?.focus();
            }}>Выбрать номер для исходящего вызова</button>}
          </> : selected
            ? <p className="notice">Вызов не состоялся. Карточка и запись недоступны.</p>
            : <p className="notice">Начните с входящего или исходящего звонка. Здесь откроется карточка абонента.</p>}
        </div>
      </div>
      <div className="stack">
        <section className="panel stack" aria-label="История звонков">
          <h2>История · {state.calls.length}</h2>
          {state.calls.length === 0 ? <p className="muted">Звонков пока нет.</p> : <div className="stack history">
            {state.calls.slice().reverse().map(call => <button key={callKey(call)} aria-pressed={callKey(call) === selection}
              onClick={() => select(callKey(call))}>
              <span>{call.direction === 'incoming' ? 'Входящий' : 'Исходящий'} · {call.phone}</span>
              <small>{call.phase === 'missed' && !call.final ? 'Ожидаем итог' : phases[call.phase]} · {call.callId}</small>
            </button>)}
          </div>}
        </section>
        <section className="panel stack" aria-label="Задачи по пропущенным">
          <h2>Перезвонить · {state.tasks.length}</h2>
          {state.tasks.length === 0 ? <p className="muted">Здесь появятся задачи по подтверждённым пропущенным вызовам.</p>
            : state.tasks.map(task => <button key={callKey(task)} onClick={() => select(callKey(task))}>
              {task.owner} · Перезвонить · {task.callId}
            </button>)}
        </section>
      </div>
    </div> : <p className="notice" role="status">Нет доступа к журналу и контактам.</p>}
    <div className="panel" id="outgoing" tabIndex={-1} hidden={!canRead}>
      <Dialer phone={phone} onEvent={receive} canRead={canRead} full={full} />
    </div>
    <div className="panel"><Intake calls={state.calls} contacts={contacts} canRead={canRead} /></div>
  </main>;
}
