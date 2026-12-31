import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallerCard, type PilotContact } from './CallerCard';
import type { CallEvent } from './calls';

const call: CallEvent = {
  connection: 'demo', callId: 'call-1', sequence: 1, direction: 'incoming', phase: 'ringing',
  final: false, phone: '+7 (000) 123-45-67', owner: 'first',
};
const finished: CallEvent = { ...call, sequence: 3, phase: 'ended', final: true };
const first: PilotContact = { id: 'one', name: 'Первый контакт', phones: ['+7 000 234 56 78', '8 000 1234567', '70001234567'] };
const second: PilotContact = { id: 'two', name: 'Второй контакт', phones: ['70001234567'] };
const props = { call, contacts: [first], onCreate: vi.fn(), canRead: true, canPlay: true, expired: false };
const choose = () => screen.getByRole('combobox', { name: 'Выберите контакт' });
const input = () => screen.getByLabelText('Имя контакта');
const create = () => screen.getByRole('button', { name: 'Создать учебный контакт' });
const recording = 'Проверить доступ к записи';
const granted = /Доступ подтверждён/;

describe('CNT-04 CallerCard', () => {
  beforeEach(() => {
    props.onCreate.mockReset();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    const request = globalThis.fetch;
    vi.unstubAllGlobals();
    expect(request).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('matches any visible phone and counts two formats on one card only once', () => {
    const { rerender } = render(<CallerCard {...props} />);
    expect(screen.getByRole('heading', { name: first.name })).toBeTruthy();
    expect(screen.getByText('Другие номера · +7 000 234 56 78')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(<CallerCard {...props} contacts={[second]} call={{ ...call, phone: '8 (000) 123-45-67' }} />);
    expect(screen.getByRole('heading', { name: second.name })).toBeTruthy();
    expect(screen.queryByText(first.name)).toBeNull();
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it('requires explicit selection and clears it when the directory loses and regains a contact', () => {
    const shared = { ...props, contacts: [first, second] };
    const { rerender } = render(<CallerCard {...shared} />);
    expect(choose()).toHaveProperty('value', '');
    expect(screen.queryByRole('heading', { name: first.name })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.change(choose(), { target: { value: second.id } });
    expect(screen.getByRole('heading', { name: second.name })).toBeTruthy();
    rerender(<CallerCard {...props} />);
    expect(document.body.textContent).not.toContain(second.name);
    rerender(<CallerCard {...shared} />);
    expect(choose()).toHaveProperty('value', '');
  });

  it('creates a local contact only for an explicit non-blank name and keeps the original number', () => {
    const { rerender } = render(<CallerCard {...props} contacts={[]} />);
    fireEvent.change(input(), { target: { value: '   ' } });
    expect(create()).toHaveProperty('disabled', true);
    fireEvent.change(input(), { target: { value: '  Учебный контакт  ' } });
    expect(props.onCreate).not.toHaveBeenCalled();
    fireEvent.click(create());
    fireEvent.click(create());
    expect(props.onCreate).toHaveBeenCalledExactlyOnceWith('Учебный контакт', call.phone);
    rerender(<CallerCard {...props} contacts={[{ id: 'new', name: 'Учебный контакт', phones: [call.phone] }]} />);
    expect(screen.getByRole('heading', { name: 'Учебный контакт' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('does not pair malformed numbers or create a contact without an identified caller', () => {
    render(<CallerCard {...props} call={{ ...call, phone: '123' }} contacts={[{ ...first, phones: ['123'] }]} />);
    expect(screen.getByText('Номер не определён.')).toBeTruthy();
    expect(screen.queryByText(first.name)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([{ callId: 'call-2' }, { connection: 'other' }, { owner: 'second' }])('resets the draft on %o', change => {
    const { rerender } = render(<CallerCard {...props} contacts={[]} />);
    fireEvent.change(input(), { target: { value: 'Черновик' } });
    rerender(<CallerCard {...props} contacts={[]} call={{ ...call, ...change }} />);
    expect(input()).toHaveProperty('value', '');
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it('retires the previous choice, number and recording when access is revoked', () => {
    const shared = { ...props, contacts: [first, second], call: finished };
    const { rerender } = render(<CallerCard {...shared} />);
    fireEvent.change(choose(), { target: { value: second.id } });
    fireEvent.click(screen.getByRole('button', { name: recording }));
    expect(screen.getByRole('status').textContent).toMatch(granted);
    rerender(<CallerCard {...shared} canRead={false} />);
    expect(screen.getByText('Нет доступа к карточке звонка.')).toBeTruthy();
    for (const value of [call.phone, first.name, second.name]) expect(document.body.textContent).not.toContain(value);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<CallerCard {...shared} />);
    expect(choose()).toHaveProperty('value', '');
    expect(screen.queryByText(granted)).toBeNull();
  });

  it('clears the name after read access is lost, including a return to the same caller', () => {
    const { rerender } = render(<CallerCard {...props} contacts={[]} />);
    fireEvent.change(input(), { target: { value: 'Черновик' } });
    rerender(<CallerCard {...props} contacts={[]} canRead={false} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(<CallerCard {...props} contacts={[]} />);
    expect(input()).toHaveProperty('value', '');
    expect(create()).toHaveProperty('disabled', true);
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it('checks a simulated recording without exposing a URL, and drops the old result on expiry or loss of playback rights', () => {
    const { rerender, container } = render(<CallerCard {...props} call={finished} />);
    fireEvent.click(screen.getByRole('button', { name: recording }));
    expect(screen.getByText(granted)).toBeTruthy();
    expect(container.querySelector('audio, video, source, a[href], iframe')).toBeNull();
    rerender(<CallerCard {...props} call={finished} expired />);
    expect(screen.getByText('Срок доступа к записи истёк.')).toBeTruthy();
    expect(screen.queryByText(granted)).toBeNull();
    rerender(<CallerCard {...props} call={finished} canPlay={false} />);
    expect(screen.getByText('Нет прав на прослушивание записи.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: recording })).toBeNull();
    rerender(<CallerCard {...props} call={finished} />);
    expect(screen.queryByText(granted)).toBeNull();
    expect(screen.getByRole('button', { name: recording })).toBeTruthy();
  });

  it.each(['ringing', 'answered', 'missed', 'failed', 'ended'] as const)('does not offer a recording for %s without a completed conversation', phase => {
    render(<CallerCard {...props} call={{ ...call, phase, final: phase === 'missed' || phase === 'failed' }} />);
    expect(screen.queryByRole('button', { name: recording })).toBeNull();
  });
});
