import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CallDesk } from './CallDesk';

const change = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const access = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Доступ к журналу' }));

describe('CNT-04/05/06 offline desk', () => {
  it('creates one new contact, reuses it for an outgoing call and reopens one request without a duplicate', () => {
    render(<CallDesk />);
    change('Учебный абонент', '+70000001003');
    change('Входящая линия', 'branch');
    click('Показать входящий звонок');
    click('Подтвердить пропущенный');
    expect(screen.queryByRole('button', { name: 'Принять' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Имя контакта'), { target: { value: 'Учебный клиент' } });
    click('Создать учебный контакт');
    change('Воронка', 'Выезды');
    change('Этап', 'Запланирован выезд');
    click('Принять');
    click('Повторить последнее событие');
    click('Закрыть заявку №1');
    change('Учебный абонент', '+70000001001');
    click('Выбрать номер для исходящего вызова');
    expect(screen.getByRole('combobox', { name: 'Учебный абонент' })).toHaveProperty('value', '+70000001003');
    click('Начать исходящий вызов');
    click('Абонент ответил');
    click('Завершить вызов');
    change('Заявка контакта', '1');
    click('Возобновить и связать');
    click('Повторить последнее событие');
    const ticket = within(screen.getByRole('article'));
    expect(ticket.getByText('Открыта')).toBeTruthy();
    expect(ticket.getByText('Звонков · 2')).toBeTruthy();
    expect(ticket.getByText(/Запланирован выезд/)).toBeTruthy();
    expect(screen.getByText('Перезвонить · 1')).toBeTruthy();
    expect(screen.getByText('Нет звонков для разбора.')).toBeTruthy();
  });

  it('suspends the dialer and hides the journal, names, numbers and pending requests on access loss', () => {
    render(<CallDesk />);
    click('Показать входящий звонок');
    click('Нет ответа на одной линии');
    click('Ответить');
    click('Завершить разговор');
    click('Начать исходящий вызов');
    access();
    expect(screen.queryByRole('article')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Мария|7000000|in-1|demo-out/);
    expect(screen.queryByRole('button')).toBeNull();
    access();
    click('Обрыв связи');
    expect(screen.getByText('История · 2')).toBeTruthy();
    expect(screen.getByText('Перезвонить · 0')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Проверить доступ к записи' })).toBeNull();
    expect(screen.getByRole('option', { name: /Входящий.*in-1/ })).toBeTruthy();
  });

  it('keeps the unassigned call in review and never dispatches a task to a default employee', () => {
    render(<CallDesk />);
    change('Кому направить', '');
    click('Показать входящий звонок');
    click('Подтвердить пропущенный');
    click('Повторить последнее событие');
    expect(screen.getByText('Перезвонить · 0')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Ответственный' })).toHaveProperty('value', '');
    click('Отклонить');
    click('Повторить последнее событие');
    expect(screen.getByText('Отклонено звонков · 1')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
  });
});
