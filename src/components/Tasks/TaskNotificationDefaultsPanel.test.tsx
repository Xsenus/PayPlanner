import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TaskNotificationDefaultsPanel } from './TaskNotificationDefaultsPanel';
import { parseTaskNotificationDefaults, serializeTaskNotificationDefaults } from '../../utils/taskNotificationDefaults';

describe('CAL-08 profile reminders', () => {
  it('round-trips an empty selection and twelve hours without changing the stored channels', () => {
    const onChange = vi.fn();
    const initial = parseTaskNotificationDefaults('{"reminders":[],"channels":["telegram"]}');
    const view = render(<TaskNotificationDefaultsPanel value={initial} onChange={onChange} />);
    const halfDay = screen.getByRole('checkbox', { name: 'За 12 часов' });
    expect(halfDay).toHaveProperty('checked', false);
    fireEvent.click(halfDay);
    const updated = parseTaskNotificationDefaults(serializeTaskNotificationDefaults(onChange.mock.calls[0][0]));
    expect(updated).toEqual({ reminders: ['before12h'], channels: ['telegram'] });
    view.rerender(<TaskNotificationDefaultsPanel value={updated} onChange={onChange} />);
    expect(halfDay).toHaveProperty('checked', true);
    fireEvent.click(halfDay);
    expect(parseTaskNotificationDefaults(serializeTaskNotificationDefaults(onChange.mock.calls[1][0]))).toEqual(initial);
  });
});
