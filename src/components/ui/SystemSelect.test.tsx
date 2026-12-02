import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SystemSelect } from './SystemSelect';

function ControlledSelect({ onValue }: { onValue?: (value: string) => void }) {
  const [value, setValue] = useState('work');
  return (
    <SystemSelect
      aria-label="Статус"
      data-testid="status-select"
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
        onValue?.(event.target.value);
      }}
    >
      <option value="new">Новая</option>
      <option value="work">В работе</option>
      <option value="done">Готово</option>
    </SystemSelect>
  );
}

describe('SystemSelect', () => {
  it('не перехватывает фокус после Escape, если пользователь уже открыл другой список', async () => {
    const user = userEvent.setup();
    render(
      <>
        <label htmlFor="profile-gender">Пол</label>
        <SystemSelect id="profile-gender" aria-label="Пол" value=""><option value="">Не указан</option></SystemSelect>
        <label htmlFor="profile-family">Семейное положение</label>
        <SystemSelect id="profile-family" aria-label="Семейное положение" value=""><option value="">Не указано</option></SystemSelect>
      </>,
    );
    const callbacks: FrameRequestCallback[] = [];
    const animationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    try {
      const gender = screen.getByRole('combobox', { name: /^Пол\./ });
      const family = screen.getByRole('combobox', { name: /^Семейное положение\./ });
      await user.click(screen.getByText('Пол', { selector: 'label' }));
      expect(gender.getAttribute('aria-expanded')).toBe('true');
      await user.keyboard('{Escape}');
      expect(gender.getAttribute('aria-expanded')).toBe('false');
      expect(callbacks).toHaveLength(1);

      await user.click(screen.getByText('Семейное положение', { selector: 'label' }));
      expect(family.getAttribute('aria-expanded')).toBe('true');
      act(() => callbacks.shift()!(performance.now()));
      expect(document.activeElement).not.toBe(gender);

      await user.keyboard('{Escape}');
      expect(family.getAttribute('aria-expanded')).toBe('false');
    } finally {
      animationFrame.mockRestore();
    }
  });

  it('показывает системный список и сохраняет интерфейс нативного onChange', () => {
    const onValue = vi.fn();
    render(<ControlledSelect onValue={onValue} />);

    fireEvent.click(screen.getByRole('combobox'));
    const listbox = screen.getByRole('listbox', { name: 'Статус' });
    fireEvent.click(within(listbox).getByRole('option', { name: 'Готово' }));

    expect(onValue).toHaveBeenCalledWith('done');
    expect(screen.getByRole('combobox').textContent).toContain('Готово');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('оставляет скрытый select для форм и существующих автотестов', () => {
    const onValue = vi.fn();
    render(<ControlledSelect onValue={onValue} />);

    const nativeSelect = screen.getByTestId('status-select');
    expect(nativeSelect.getAttribute('data-system-select-native')).toBe('true');
    expect(nativeSelect.className).toContain('fixed left-0 top-0');
    fireEvent.change(nativeSelect, { target: { value: 'new' } });

    expect(onValue).toHaveBeenCalledWith('new');
    expect(screen.getByRole('combobox').textContent).toContain('Новая');
  });

  it('добавляет поиск только для длинных списков и фильтрует варианты', () => {
    render(
      <SystemSelect aria-label="Исполнитель" defaultValue="user-1">
        {Array.from({ length: 15 }, (_, index) => (
          <option key={index} value={`user-${index + 1}`}>Сотрудник {index + 1}</option>
        ))}
      </SystemSelect>,
    );

    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByPlaceholderText('Поиск по списку');
    fireEvent.change(search, { target: { value: 'Сотрудник 14' } });

    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByRole('option', { name: 'Сотрудник 14' })).toBeTruthy();
    expect(within(listbox).queryByRole('option', { name: 'Сотрудник 2' })).toBeNull();
  });

  it('не позволяет выбрать отключённый вариант', () => {
    const onChange = vi.fn();
    render(
      <SystemSelect aria-label="Роль" value="user" onChange={onChange}>
        <option value="user">Пользователь</option>
        <option value="admin" disabled>Администратор</option>
      </SystemSelect>,
    );

    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'Администратор' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('поддерживает многострочное оформление выбранного значения и пунктов', () => {
    const renderPerson = () => (
      <span>
        <strong>Иванов Иван Иванович</strong>
        <small>ivanov@example.com</small>
      </span>
    );

    render(
      <SystemSelect
        aria-label="Исполнитель"
        value="7"
        renderValue={renderPerson}
        renderOption={renderPerson}
      >
        <option value="7">Иванов Иван Иванович — ivanov@example.com</option>
      </SystemSelect>,
    );

    const combobox = screen.getByRole('combobox');
    expect(within(combobox).getByText('Иванов Иван Иванович')).toBeTruthy();
    expect(within(combobox).getByText('ivanov@example.com')).toBeTruthy();

    fireEvent.click(combobox);
    const option = screen.getByRole('option', { name: 'Иванов Иван Иванович — ivanov@example.com' });
    expect(within(option).getByText('Иванов Иван Иванович')).toBeTruthy();
    expect(within(option).getByText('ivanov@example.com')).toBeTruthy();
  });
});
