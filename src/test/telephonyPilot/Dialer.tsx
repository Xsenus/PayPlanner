import { useId, useRef, useState } from 'react';
import type { CallEvent } from './calls';

const extensions = { Анна: '101', Максим: '102' };
const conditions = {
  ready: 'Всё работает',
  disabled: 'Сотрудник отключён',
  unmapped: 'Нет внутреннего номера',
  unpaid: 'Телефонная связь не оплачена',
  offline: 'Нет связи с телефонной станцией',
  browser: 'Браузер не поддерживает звонки',
  microphone: 'Нет доступа к микрофону',
};
type Condition = keyof typeof conditions;
type ActiveCall = { event: CallEvent; tab: string };

// Shared only by dialer instances in this page. No browser or telephony APIs.
let nextCall = 0;

export function Dialer({ phone, onEvent, canRead = true, full = false }: {
  phone: string; onEvent: (call: CallEvent) => void; canRead?: boolean; full?: boolean;
}) {
  const statusId = useId();
  const [employee, setEmployee] = useState<keyof typeof extensions>('Анна');
  const [channel, setChannel] = useState('browser');
  const [condition, setCondition] = useState<Condition>('ready');
  const [headset, setHeadset] = useState(true);
  const [tab, setTab] = useState('1');
  const [active, setActive] = useState<ActiveCall | null>(null);
  const current = useRef<ActiveCall | null>(null);
  const [result, setResult] = useState('');
  if (!canRead) return null;

  const browser = channel === 'browser';
  const browserIssue = condition === 'browser' || condition === 'microphone';
  const blocked = full ? 'Журнал заполнен. Для нового примера перезагрузите страницу.'
    : !/^\+[1-9]\d{6,14}$/.test(phone) ? 'Выберите учебный номер с кодом страны.'
    : condition !== 'ready' && (browser || !browserIssue) ? conditions[condition] + '.'
    : browser && !headset ? 'Подключите гарнитуру или выберите настольный телефон.'
    : '';
  const otherTab = active !== null && active.tab !== tab;
  const ringing = active?.event.phase === 'ringing';

  function start() {
    if (blocked || active || current.current) return;
    const event: CallEvent = {
      connection: 'office', callId: `demo-out-${++nextCall}`, sequence: 1,
      direction: 'outgoing', phase: 'ringing', final: false, phone, owner: employee,
    };
    // Lock before notifying the parent, even if another click arrives before React renders.
    current.current = { event, tab };
    setActive(current.current);
    setResult('');
    onEvent({ ...event });
  }

  function advance(phase: 'answered' | 'ended' | 'failed', message = '') {
    if (!active || current.current !== active || otherTab || (phase === 'answered' && !ringing)) return;
    const event: CallEvent = { ...active.event, sequence: active.event.sequence + 1, phase, final: phase !== 'answered' };
    current.current = event.final ? null : { event, tab };
    setActive(current.current);
    if (event.final) setResult(`${event.phone} · ${message}`);
    onEvent({ ...event });
  }

  return (
    <section className="stack" aria-label="Учебный исходящий вызов">
      <div className="row">
        <h2>Исходящий вызов</h2>
        <span className="tag">Без звука и реальных звонков</span>
      </div>
      <div className="row">
        <label className="stack">Сотрудник
          <select value={employee} disabled={!!active} onChange={e => setEmployee(e.target.value as keyof typeof extensions)}>
            <option>Анна</option>
            <option>Максим</option>
          </select>
        </label>
        <label className="stack">Канал
          <select value={channel} disabled={!!active} onChange={e => setChannel(e.target.value)}>
            <option value="browser">В браузере</option>
            <option value="desk">Настольный телефон</option>
          </select>
        </label>
        <label className="stack">Учебная вкладка
          <select value={tab} onChange={e => setTab(e.target.value)}>
            <option value="1">Вкладка 1</option>
            <option value="2">Вкладка 2</option>
          </select>
        </label>
      </div>
      <div className="row">
        <label className="stack">Условия вызова
          <select value={condition} disabled={!!active} onChange={e => setCondition(e.target.value as Condition)}>
            {Object.entries(conditions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {browser && <label className="row">
          <input type="checkbox" checked={headset} disabled={!!active} onChange={e => setHeadset(e.target.checked)} />
          Гарнитура подключена
        </label>}
      </div>
      <div id={statusId} role="status" aria-atomic="true" className="stack">
        <div className="row">
          <strong>{employee}{condition !== 'unmapped' && ` · доб. ${extensions[employee]}`}</strong>
          <span aria-hidden="true">→</span>
          <strong>{active?.event.phone ?? (phone || 'Номер не выбран')}</strong>
          {active && <span className="tag">{ringing ? 'Идёт вызов' : 'Идёт разговор'}</span>}
        </div>
        {active && active.event.phone !== phone && <p className="muted">Смена номера действует со следующего вызова.</p>}
        {otherTab && <p className="notice">Для управления вызовом вернитесь во вкладку {active.tab}.</p>}
        {!active && result && <p className="muted">{result}</p>}
        {!active && blocked && <p className="notice">{blocked}</p>}
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={!!active || !!blocked} aria-describedby={statusId} onClick={start}>
          Начать исходящий вызов
        </button>
        {active && ringing && <>
          <button type="button" disabled={otherTab} onClick={() => advance('answered')}>Абонент ответил</button>
          <button type="button" disabled={otherTab} onClick={() => advance('failed', 'Абонент отклонил вызов')}>Отклонить вызов</button>
        </>}
        {active && <>
          <button type="button" disabled={otherTab} onClick={() => advance('failed', 'Связь прервалась')}>Обрыв связи</button>
          <button type="button" disabled={otherTab} onClick={() => ringing
            ? advance('failed', 'Вызов отменён до ответа')
            : advance('ended', 'Разговор завершён')}>Завершить вызов</button>
        </>}
      </div>
    </section>
  );
}
