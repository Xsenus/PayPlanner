import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialer } from './Dialer';
import type { CallEvent } from './calls';

const first = '+70001234567';
const second = '+70007654321';
const start = 'Начать исходящий вызов';
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const select = (name: string) => screen.getByRole('combobox', { name });
const choose = (name: string, value: string) => fireEvent.change(select(name), { target: { value } });
const status = () => screen.getByRole('status').textContent;

function setup(phone = first) {
  const events: CallEvent[] = [];
  const onEvent = (event: CallEvent) => { events.push(event); };
  const view = render(<Dialer phone={phone} onEvent={onEvent} />);
  return {
    events, onEvent, unmount: view.unmount,
    changePhone: (next: string) => view.rerender(<Dialer phone={next} onEvent={onEvent} />),
  };
}

describe('CNT-05 Dialer', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); });
  afterEach(() => {
    const request = globalThis.fetch;
    vi.unstubAllGlobals();
    expect(request).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('starts only on demand and keeps the original number and route until the call ends', () => {
    const { events, changePhone } = setup();
    choose('Сотрудник', 'Максим');
    choose('Канал', 'desk');
    changePhone(second);
    expect(events).toEqual([]);
    expect(status()).toContain('Максим · доб. 102');
    const dial = button(start);
    act(() => { dial.click(); dial.click(); });
    expect(events).toHaveLength(1);
    const initial = events[0];
    expect(initial).toEqual({
      callId: expect.any(String), sequence: 1, connection: 'office', phone: second,
      owner: 'Максим', phase: 'ringing', direction: 'outgoing', final: false,
    });
    for (const control of ['Сотрудник', 'Канал', 'Условия вызова']) {
      expect(select(control)).toHaveProperty('disabled', true);
    }
    changePhone(first);
    expect(status()).toContain(second);
    expect(status()).toContain('со следующего вызова');
    click('Абонент ответил');
    expect(status()).toContain('Идёт разговор');
    click('Завершить вызов');
    expect(events).toEqual([
      initial, { ...initial, sequence: 2, phase: 'answered' }, { ...initial, sequence: 3, phase: 'ended', final: true },
    ]);
    expect(status()).toContain('Разговор завершён');
    click(start);
    expect(events[3]).toMatchObject({ phone: first, sequence: 1, phase: 'ringing' });
    expect(events[3].callId).not.toBe(initial.callId);
  });

  it('lets the other simulated tab observe the call but not start, answer or terminate it', () => {
    const { events } = setup();
    choose('Учебная вкладка', '2');
    click(start);
    choose('Учебная вкладка', '1');
    expect(status()).toContain('вернитесь во вкладку 2');
    for (const name of [start, 'Абонент ответил', 'Отклонить вызов', 'Завершить вызов', 'Обрыв связи']) {
      expect(button(name)).toHaveProperty('disabled', true);
      click(name);
    }
    expect(events).toHaveLength(1);
    choose('Учебная вкладка', '2');
    click('Абонент ответил');
    click('Обрыв связи');
    expect(events[2]).toEqual({ ...events[0], sequence: 3, phase: 'failed', final: true });
    expect(status()).toContain('Связь прервалась');
    choose('Учебная вкладка', '1');
    click(start);
    expect(events[3]).toMatchObject({ owner: 'Анна', phone: first, phase: 'ringing' });
  });

  it.each([
    ['disabled', 'Сотрудник отключён'],
    ['unmapped', 'Нет внутреннего номера'],
    ['unpaid', 'Телефонная связь не оплачена'],
    ['offline', 'Нет связи с телефонной станцией'],
  ])('blocks both channels while %s and requires another explicit start', (condition, reason) => {
    const { events } = setup();
    choose('Условия вызова', condition);
    for (const channel of ['browser', 'desk']) {
      choose('Канал', channel);
      expect(status()).toContain(reason);
      expect(button(start)).toHaveProperty('disabled', true);
      click(start);
    }
    choose('Условия вызова', 'ready');
    expect(button(start)).toHaveProperty('disabled', false);
    expect(events).toEqual([]);
  });

  it('requires a valid number, browser and headset without requesting microphone access', () => {
    const { events, changePhone } = setup('');
    expect(status()).toContain('Выберите учебный номер');
    click(start);
    changePhone('123');
    click(start);
    changePhone(first);
    choose('Условия вызова', 'browser');
    expect(status()).toContain('Браузер не поддерживает звонки');
    click(start);
    choose('Условия вызова', 'microphone');
    expect(status()).toContain('Нет доступа к микрофону');
    click(start);
    choose('Условия вызова', 'ready');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Гарнитура подключена' }));
    expect(status()).toContain('Подключите гарнитуру');
    click(start);
    choose('Канал', 'desk');
    expect(events).toEqual([]);
    click(start);
    expect(events).toHaveLength(1);
  });

  it.each([
    ['Отклонить вызов', 'Абонент отклонил вызов'],
    ['Завершить вызов', 'Вызов отменён до ответа'],
  ])('closes a call before answer once and never reuses the id on remount for %s', (action, message) => {
    const { events, unmount, onEvent } = setup();
    click(start);
    click(action);
    expect(status()).toContain(message);
    expect(events[1]).toEqual({ ...events[0], sequence: 2, phase: 'failed', final: true });
    unmount();
    render(<Dialer phone={first} onEvent={onEvent} />);
    expect(events).toHaveLength(2);
    click(start);
    expect(events[2].callId).not.toBe(events[0].callId);
  });
});
