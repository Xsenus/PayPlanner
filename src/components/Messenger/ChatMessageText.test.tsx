import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ChatMessageText } from './ChatMessageText';

const person = { name: 'Учебный участник' };
const peopleById = new Map([[8, person]]);

it('keeps bare HTTP links intact without turning their URL constituents into mentions or task actions', () => {
  const url = 'https://example.test/items/@8?next=@[9]#103';
  const second = 'http://example.test/users/@8?mode=read.';
  const onOpenPerson = vi.fn();
  const onOpenTask = vi.fn();
  render(<ChatMessageText text={`Проверить ${url} и ${second} затем @[8] и №101.`} peopleById={peopleById} onOpenPerson={onOpenPerson} onOpenTask={onOpenTask} />);

  const links = screen.getAllByRole('link');
  expect(links.map(link => link.getAttribute('href'))).toEqual([url, second]);
  expect(links.map(link => link.textContent)).toEqual([url, second]);
  for (const link of links) {
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
  }
  expect(screen.queryByText('@участник #9')).toBeNull();
  const mention = screen.getByRole('button', { name: '@Учебный участник' });
  const task = screen.getByRole('button', { name: '№101' });
  expect(screen.getAllByRole('button')).toEqual([mention, task]);
  expect(onOpenPerson).not.toHaveBeenCalled();
  expect(onOpenTask).not.toHaveBeenCalled();
  fireEvent.click(mention);
  expect(onOpenPerson).toHaveBeenCalledExactlyOnceWith(person);
  fireEvent.click(task);
  expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(101);
});

it('keeps known-only links intact in the mode that masks unknown mentions and never exposes a masked id', () => {
  const knownUrl = 'https://example.test/u/@8?next=@[8]';
  const maskedUrl = 'https://example.test/mixed/@8?next=@[999]';
  const onOpenPerson = vi.fn();
  const { container } = render(<ChatMessageText
    text={`${knownUrl} и ${maskedUrl} или https://example.test/unknown/@999 затем @[999]`}
    peopleById={peopleById}
    onOpenPerson={onOpenPerson}
    hideUnknownMentionId
  />);
  expect(screen.getByRole('link', { name: knownUrl }).getAttribute('href')).toBe(knownUrl);
  const links = screen.getAllByRole('link');
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    knownUrl,
    'https://example.test/mixed/',
    'https://example.test/unknown/',
  ]);
  expect(container.textContent).not.toContain('999');
  for (const link of links) expect(link.getAttribute('href')).not.toContain('999');
  expect(screen.getAllByText('@участник')).toHaveLength(3);
  expect(screen.getAllByRole('button', { name: '@Учебный участник' })).toHaveLength(1);
  expect(onOpenPerson).not.toHaveBeenCalled();
});

it('preserves formatting, lists, and ordinary known and unknown mentions outside bare URLs', () => {
  const { container } = render(<ChatMessageText
    text={'**иск** *отзыв* `акт` **https://example.test/strong** `https://example.test/code` https://example.test/plain ftp://example.test/plain\n- Пункт @[8]\n- @999'}
    peopleById={peopleById}
  />);
  expect(container.querySelectorAll('strong')).toHaveLength(2);
  expect(container.querySelector('strong:last-of-type')?.textContent).toBe('https://example.test/strong');
  expect(container.querySelector('em')?.textContent).toBe('отзыв');
  expect(Array.from(container.querySelectorAll('code')).map(code => code.textContent)).toEqual(['акт', 'https://example.test/code']);
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['https://example.test/plain']);
  const list = screen.getByRole('list');
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  expect(within(list).getByText('@Учебный участник')).toBeTruthy();
  expect(within(list).getByText('@участник #999')).toBeTruthy();
});

it('preserves the no-callback conversation display and masks unknown ids when no people have been resolved', () => {
  const knownUrl = 'https://example.test/known/@8';
  const unknownUrl = 'https://example.test/hidden/@[999]';
  const { container, rerender } = render(<ChatMessageText
    text={`${knownUrl} и ${unknownUrl} @[8] @999`}
    peopleById={peopleById}
    hideUnknownMentionId
  />);
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    knownUrl,
    'https://example.test/hidden/',
  ]);
  expect(screen.getByText('@Учебный участник')).toBeTruthy();
  expect(screen.getAllByText('@участник')).toHaveLength(2);
  expect(screen.queryByRole('button')).toBeNull();
  expect(container.textContent).not.toContain('999');
  rerender(<ChatMessageText text={`${knownUrl} и ${unknownUrl} @[8] @999`} hideUnknownMentionId />);
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    'https://example.test/known/',
    'https://example.test/hidden/',
  ]);
  expect(screen.getAllByText('@участник')).toHaveLength(4);
  expect(container.textContent).not.toContain('999');
  expect(container.textContent).not.toContain('@8');
  expect(screen.queryByRole('button')).toBeNull();
});

it('does not reclassify a protected URL after a separate mention splits preceding emphasis', () => {
  const url = 'https://example.test/u/@9';
  const { container } = render(<ChatMessageText text={`*A @8* ${url} *tail*`} peopleById={peopleById} />);
  expect(Array.from(container.querySelectorAll('em')).some(em => em.textContent === 'tail')).toBe(true);
  expect(screen.getByRole('link', { name: url }).getAttribute('href')).toBe(url);
  expect(screen.getByText('@Учебный участник')).toBeTruthy();
});
