import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';
import { TaskCalendarSelection } from './TaskCalendarSelection';
import { normalizeCalendarSelection } from './taskCalendarSelectionPreferences';

const person = (id: number, name: string): TaskJournalAssignee => ({ id, name, email: '' });
const assignees = [person(7, 'Иван Иванов'), person(8, 'Иван Иванов'), person(9, 'Ольга Орлова')];
const empty = normalizeCalendarSelection({ all: false });

async function openPeople() {
  const user = userEvent.setup();
  await user.click(screen.getByText(/^Календари сотрудников ·/));
  return { user, people: within(screen.getByRole('group', { name: 'Сотрудники' })) };
}

describe('TaskCalendarSelection employee labels', () => {
  it('distinguishes namesakes in directory order and selects only the clicked employee ID', async () => {
    const onChange = vi.fn();
    const view = render(<TaskCalendarSelection assignees={assignees} selection={empty} onChange={onChange} />);
    const { user, people } = await openPeople();
    const expected = ['Иван Иванов (№7)', 'Иван Иванов (№8)', 'Ольга Орлова'];
    const boxes = people.getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((box) => box.labels?.[0]?.textContent)).toEqual(expected);
    for (const [i, name] of expected.entries()) expect(people.getByRole('checkbox', { name })).toBe(boxes[i]);
    await user.click(people.getByText('Иван Иванов (№8)'));
    const onlyEight = { ...empty, userIds: [8] };
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(onlyEight);
    view.rerender(<TaskCalendarSelection assignees={assignees} selection={onlyEight} onChange={onChange} />);
    expect(boxes.map((box) => box.checked)).toEqual([false, true, false]);
  });

  it('distinguishes names that are identical after whitespace is collapsed on screen', async () => {
    const namesakes = [person(7, 'Иван  Иванов'), person(8, 'Иван Иванов')];
    render(<TaskCalendarSelection assignees={namesakes} selection={empty} onChange={vi.fn()} />);
    const { people } = await openPeople();
    for (const id of [7, 8]) {
      expect(people.getByRole('checkbox', { name: `Иван Иванов (№${id})` })).toBeTruthy();
    }
  });

  it('distinguishes a generated label from literal names that already contain an ID suffix', async () => {
    const directory = [
      person(7, 'Иван Иванов'), person(8, 'Иван Иванов'),
      person(9, 'Иван Иванов (№7)'), person(10, 'Иван Иванов (№7) (№9)'),
      person(11, 'Ольга Орлова'),
    ];
    const onChange = vi.fn();
    const view = render(<TaskCalendarSelection assignees={directory} selection={empty} onChange={onChange} />);
    const { user, people } = await openPeople();
    const labels = [
      'Иван Иванов (№7)', 'Иван Иванов (№8)', 'Иван Иванов (№7) (№9)',
      'Иван Иванов (№7) (№9) (№10)', 'Ольга Орлова',
    ];
    const boxes = people.getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((box) => box.labels?.[0]?.textContent)).toEqual(labels);
    for (const [i, name] of labels.entries()) expect(people.getByRole('checkbox', { name })).toBe(boxes[i]);
    await user.click(people.getByRole('checkbox', { name: labels[2] }));
    const selected = { ...empty, userIds: [9] };
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(selected);
    view.rerender(<TaskCalendarSelection assignees={directory} selection={selected} onChange={onChange} />);
    expect(boxes.map((box) => box.checked)).toEqual([false, false, true, false, false]);
  });

  it('distinguishes equivalent Unicode names and literal collisions without rewriting displayed names', async () => {
    const composed = 'Андрей';
    const decomposed = 'Андреи\u0306';
    expect(composed).not.toBe(decomposed);
    expect(composed.normalize('NFC')).toBe(decomposed.normalize('NFC'));
    const directory = [
      person(7, composed), person(8, decomposed),
      person(9, decomposed + ' (№7)'), person(10, composed + ' (№7) (№9)'),
      person(11, 'Ольга Орлова'), person(12, 'A'), person(13, '\uFF21'),
    ];
    const onChange = vi.fn();
    const view = render(<TaskCalendarSelection assignees={directory} selection={empty} onChange={onChange} />);
    const { user, people } = await openPeople();
    const labels = [
      composed + ' (№7)', decomposed + ' (№8)',
      decomposed + ' (№7) (№9)', composed + ' (№7) (№9) (№10)',
      'Ольга Орлова', 'A', '\uFF21',
    ];
    const boxes = people.getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((box) => box.labels?.[0]?.textContent)).toEqual(labels);
    for (const [i, name] of labels.entries()) {
      expect(people.getByRole('checkbox', { name: accessibleName => accessibleName.normalize('NFC') === name.normalize('NFC') })).toBe(boxes[i]);
    }
    await user.click(people.getByRole('checkbox', { name: accessibleName => accessibleName.normalize('NFC') === labels[1].normalize('NFC') }));
    const selected = { ...empty, userIds: [8] };
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(selected);
    view.rerender(<TaskCalendarSelection assignees={directory} selection={selected} onChange={onChange} />);
    expect(boxes.map((box) => box.checked)).toEqual([false, true, false, false, false, false, false]);
  });

  it('removes the suffix once the directory contains only one of the namesakes', async () => {
    const selection = { ...empty, userIds: [8] };
    const onChange = vi.fn();
    const view = render(<TaskCalendarSelection assignees={assignees} selection={selection} onChange={onChange} />);
    const { people } = await openPeople();
    expect(people.getByRole<HTMLInputElement>('checkbox', { name: 'Иван Иванов (№8)' }).checked).toBe(true);
    view.rerender(<TaskCalendarSelection assignees={assignees.slice(1)} selection={selection} onChange={onChange} />);
    expect(people.getByRole<HTMLInputElement>('checkbox', { name: 'Иван Иванов' }).checked).toBe(true);
    expect(people.queryByText(/№/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
