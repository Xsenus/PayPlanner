import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CallEvent } from './calls';
import type { PilotContact } from './CallerCard';
import { Intake } from './Intake';

const incoming: CallEvent = {
  connection: 'office', callId: 'one', direction: 'incoming', phase: 'ended',
  final: true, sequence: 3, phone: '+70000001001', owner: 'Анна',
};
const outgoing: CallEvent = { ...incoming, direction: 'outgoing', callId: 'two' };
const missed: CallEvent = { ...incoming, phase: 'missed', callId: 'three' };
const first: PilotContact = { id: 'a', name: 'Первый абонент', phones: ['+70000001002', '8 (000) 000-10-01', incoming.phone] };
const second: PilotContact = { id: 'b', name: 'Другой абонент', phones: [incoming.phone] };
const view = (calls: CallEvent[], contacts = [first], canRead = true) =>
  <Intake calls={calls} contacts={contacts} canRead={canRead} />;
const select = (name: string) => screen.getByRole('combobox', { name });
const change = (name: string, value: string) => fireEvent.change(select(name), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const noAccept = () => expect(screen.queryByRole('button', { name: 'Принять' })).toBeNull();

function consultation() {
  change('Воронка', 'Консультации');
  change('Этап', 'Назначена встреча');
}

describe('CNT-06 synthetic intake', () => {
  it('waits for a final conversation or incoming missed call and keeps rejection across retries', () => {
    const { rerender } = render(view([
      { ...missed, final: false }, { ...incoming, phase: 'failed' }, { ...outgoing, phase: 'missed' },
      { ...incoming, callId: 'live', phase: 'answered', final: false },
    ]));
    expect(screen.queryByRole('button')).toBeNull();
    rerender(view([missed]));
    expect(screen.getByRole('option', { name: /Пропущенный/ })).toBeTruthy();
    click('Отклонить');
    rerender(view([missed, { ...missed, sequence: 4 }]));
    expect(screen.getByText('Отклонено звонков · 1')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('requires a valid stage and owner and resets the stage when the funnel changes', () => {
    render(view([{ ...incoming, owner: null }]));
    expect(screen.getByText(first.name)).toBeTruthy();
    expect(screen.getByText('Офис · +70000002001')).toBeTruthy();
    expect(select('Этап')).toHaveProperty('disabled', true);
    consultation();
    expect(button('Принять')).toHaveProperty('disabled', true);
    change('Ответственный', 'Максим');
    change('Воронка', 'Сопровождение');
    expect(select('Этап')).toHaveProperty('value', '');
    expect(button('Принять')).toHaveProperty('disabled', true);
    change('Этап', 'Сбор документов');
    click('Принять');
    expect(screen.getByText('+70000002001 · Сопровождение · Сбор документов · Максим')).toBeTruthy();
  });

  it('distinguishes the same call ID on two lines and suppresses duplicate submissions', () => {
    const branch = { ...outgoing, connection: 'branch', callId: incoming.callId };
    const { rerender } = render(view([incoming, incoming]));
    consultation();
    const accept = button('Принять');
    fireEvent.click(accept);
    fireEvent.click(accept);
    rerender(view([{ ...incoming, sequence: 4 }, branch]));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Филиал · +70000002002')).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Сопровождение' })).toBeNull();
    change('Воронка', 'Выезды');
    change('Этап', 'Запланирован выезд');
    click('Принять');
    expect(screen.getByText('+70000002002 · Выезды · Запланирован выезд · Анна')).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(2);
    noAccept();
  });

  it('links to an open request and explicitly reopens a closed request on another call', () => {
    const { rerender } = render(view([incoming, outgoing, missed]));
    consultation();
    click('Принять');
    change('Заявка контакта', '1');
    click('Связать с существующей');
    expect(screen.getByText('Звонков · 2')).toBeTruthy();
    click('Закрыть заявку №1');
    change('Заявка контакта', '1');
    expect(screen.getByText('Закрыта')).toBeTruthy();
    click('Возобновить и связать');
    rerender(view([missed, outgoing, incoming, missed]));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Открыта')).toBeTruthy();
    expect(screen.getByText('Звонков · 3')).toBeTruthy();
    noAccept();
  });

  it('waits for contact creation elsewhere and never guesses an unknown line or malformed phone', () => {
    const { rerender } = render(view([incoming], []));
    expect(screen.getByText(/Создайте контакт в карточке/)).toBeTruthy();
    noAccept();
    rerender(view([incoming]));
    expect(select('Воронка')).toHaveProperty('value', '');
    rerender(view([{ ...incoming, phone: '123' }], [{ ...first, phones: ['123'] }]));
    noAccept();
    rerender(view([{ ...incoming, connection: 'unknown' }]));
    expect(screen.getByText('Для линии не настроена воронка.')).toBeTruthy();
    noAccept();
  });

  it('requires an explicit contact on a shared number and limits linking to that contact', () => {
    render(view([incoming, missed], [first, second]));
    noAccept();
    change('Контакт для заявки', first.id);
    consultation();
    change('Контакт для заявки', second.id);
    expect(select('Воронка')).toHaveProperty('value', '');
    consultation();
    click('Принять');
    expect(screen.getByText('№1 · Другой абонент')).toBeTruthy();
    noAccept();
    change('Контакт для заявки', first.id);
    expect(screen.queryByRole('combobox', { name: 'Заявка контакта' })).toBeNull();
    change('Контакт для заявки', second.id);
    expect(select('Заявка контакта')).toBeTruthy();
  });

  it('drops old choices on call, contact list or access changes, including restoration', () => {
    const { rerender } = render(view([incoming, outgoing]));
    consultation();
    change('Ответственный', 'Максим');
    const target = screen.getByRole<HTMLOptionElement>('option', { name: /Исходящий/ });
    change('Звонок для разбора', target.value);
    expect(select('Воронка')).toHaveProperty('value', '');
    expect(select('Ответственный')).toHaveProperty('value', 'Анна');
    consultation();
    rerender(view([outgoing], [second]));
    expect(document.body.textContent).not.toContain(first.name);
    expect(select('Этап')).toHaveProperty('value', '');
    consultation();
    rerender(view([outgoing], [second], false));
    expect(document.body.textContent).not.toContain(second.name);
    expect(document.body.textContent).not.toContain(outgoing.phone);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(view([outgoing], [second]));
    expect(select('Воронка')).toHaveProperty('value', '');
  });

  it('hides committed data when its source disappears and never duplicates it on restoration', () => {
    const { rerender } = render(view([incoming]));
    consultation();
    click('Принять');
    for (const hidden of [
      view([incoming], [first], false), view([]), view([incoming], []),
      view([{ ...incoming, phone: '+70000001003' }]), view([{ ...incoming, phase: 'failed' }]),
    ]) {
      rerender(hidden);
      expect(screen.queryByRole('article')).toBeNull();
      expect(document.body.textContent).not.toContain(first.name);
      noAccept();
    }
    rerender(view([incoming], [{ ...first, name: 'Новое имя' }]));
    expect(screen.getByText('№1 · Новое имя')).toBeTruthy();
    expect(document.body.textContent).not.toContain(first.name);
    noAccept();
  });
});
