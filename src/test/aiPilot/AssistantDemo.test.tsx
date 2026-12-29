import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantDemo } from './AssistantDemo';
import { PILOT_EXAMPLES, searchPilot } from './localSearch';

const [documents, meeting] = PILOT_EXAMPLES;
const button = (name: string) => screen.getByRole('button', { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const draft = () => screen.findByRole('region', { name: 'Черновик ответа' });

function ask(question = documents) {
  change('Вопрос по делу', question);
  fireEvent.click(button('Найти ответ'));
}

function noDraft() {
  expect(screen.queryByRole('region', { name: 'Черновик ответа' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Источники' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скопировать черновик' })).toBeNull();
}

function delayedSearch() {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  // Simulate a search that ignores abort and returns a genuine result for the old request.
  const search = vi.fn(searchPilot).mockImplementationOnce(async (scope, question) => {
    const answer = await searchPilot(scope, question);
    await gate;
    return answer;
  });
  return { search, release };
}

describe('AI-02 AssistantDemo', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); });
  afterEach(() => {
    const requests = globalThis.fetch;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    expect(requests).not.toHaveBeenCalled();
  });

  it('retains the example while collapsed, cites the source and copies only on explicit request', async () => {
    const search = vi.fn(searchPilot);
    const copy = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    render(<AssistantDemo search={search} copy={copy} />);
    fireEvent.click(button(documents));
    fireEvent.click(button('Свернуть'));
    fireEvent.click(button('Развернуть'));
    expect(screen.getByLabelText('Вопрос по делу')).toHaveProperty('value', documents);
    expect(search).not.toHaveBeenCalled();
    fireEvent.click(button('Найти ответ'));
    const answer = await draft();
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      profileId: 'lawyer', caseId: 'alpha-01', revision: 1, access: true,
    }), documents, expect.any(AbortSignal));
    const expected = await searchPilot(search.mock.calls[0][0], documents);
    expect(answer.textContent).toContain(expected.sources[0].excerpt);
    expect(answer.textContent).toContain('Точное совпадение');
    const sources = screen.getByRole('region', { name: 'Источники' });
    expect(sources.textContent).toContain(expected.sources[0].title);
    fireEvent.click(button('Полезно'));
    expect(button('Полезно').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Не помогло'));
    expect(button('Полезно').getAttribute('aria-pressed')).toBe('false');
    expect(button('Не помогло').getAttribute('aria-pressed')).toBe('true');
    expect(copy).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button('Скопировать черновик')); });
    expect(copy).toHaveBeenCalledExactlyOnceWith(expected.draft);
    expect(expected.draft).toContain('фрагмент 1, версия 1');
  });

  it('does not acknowledge a late copy on a different answer', async () => {
    let finish!: () => void;
    const copy = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<AssistantDemo copy={copy} />);
    ask();
    await draft();
    fireEvent.click(button('Скопировать черновик'));
    ask(meeting);
    expect((await draft()).textContent).toContain('12 апреля 2030');
    await act(async () => { finish(); });
    expect(copy).toHaveBeenCalledOnce();
    expect(screen.queryByText('Черновик скопирован.')).toBeNull();
  });

  it.each(['Профиль', 'Учебное дело', 'Версия источника', 'Доступ к делу', 'Новый сеанс', 'Вопрос по делу'])(
    'invalidates the draft, citations and copy action on changing %s', async label => {
      render(<AssistantDemo />);
      ask();
      await draft();
      if (label === 'Новый сеанс') fireEvent.click(button(label));
      else if (label === 'Доступ к делу') fireEvent.click(screen.getByLabelText(label));
      else if (label === 'Профиль') change(label, 'partner');
      else if (label === 'Учебное дело') change(label, 'alpha-02');
      else change(label, label === 'Версия источника' ? '2' : meeting);
      noDraft();
      expect(screen.queryByText(/перечень приложений/u)).toBeNull();
      if (label === 'Версия источника') {
        ask();
        expect((await draft()).textContent).toContain('лист изменений');
      }
    });

  it('exposes neither restricted excerpts nor a partial draft beyond the context budget', async () => {
    render(<AssistantDemo />);
    ask('Архив материалов');
    expect(await screen.findByText(/Превышен лимит/u)).toBeTruthy();
    noDraft();
    change('Профиль', 'trainee');
    ask(meeting);
    expect(await screen.findByText(/нет ответа на этот вопрос/u)).toBeTruthy();
    expect(screen.queryByText(/12 апреля 2030/u)).toBeNull();
    noDraft();
  });

  it('rejects a forged draft and citation even when copied from a valid search', async () => {
    const search = vi.fn<typeof searchPilot>(async (scope, question) => {
      const answer = await searchPilot(scope, question);
      return { ...answer, draft: 'Поддельный ответ', sources: [{ ...answer.sources[0], title: 'Поддельный источник' }] };
    });
    render(<AssistantDemo search={search} />);
    await act(async () => { ask(); });
    expect(search).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toContain('Не удалось сверить ответ');
    noDraft();
    expect(screen.queryByText(/Поддельный/u)).toBeNull();
  });

  it.each(['cancel', 'timeout', 'revoke'])('ignores a late response after %s and never retries automatically', async mode => {
    if (mode === 'timeout') vi.useFakeTimers();
    const { search, release } = delayedSearch();
    render(<AssistantDemo search={search} />);
    await act(async () => { ask(); });
    const signal = search.mock.calls[0][2]!;
    if (mode === 'timeout') {
      await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
      expect(signal.aborted).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      vi.useRealTimers();
    } else if (mode === 'cancel') fireEvent.click(button('Отменить'));
    else {
      fireEvent.click(screen.getByLabelText('Доступ к делу'));
      fireEvent.click(screen.getByLabelText('Доступ к делу'));
    }
    expect(signal.aborted).toBe(true);
    await act(async () => { release(); });
    expect(search).toHaveBeenCalledOnce();
    noDraft();
    if (mode !== 'revoke') {
      fireEvent.click(button('Повторить'));
      await draft();
      expect(search).toHaveBeenCalledTimes(2);
      expect(search.mock.calls[1][1]).toBe(documents);
    }
  });

  it('allows an explicit retry after a failure without exposing technical details', async () => {
    const search = vi.fn(searchPilot).mockRejectedValueOnce(new Error('Private provider error'));
    render(<AssistantDemo search={search} />);
    ask();
    const retry = await screen.findByRole('button', { name: 'Повторить' });
    noDraft();
    expect(screen.queryByText(/Private provider error/u)).toBeNull();
    expect(search).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await draft();
    expect(search).toHaveBeenCalledTimes(2);
  });
});
