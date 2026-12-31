import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseJournalRow } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { CaseEnforcementJournal } from './CaseEnforcementJournal';

const api = vi.hoisted(() => ({
  getCaseJournal: vi.fn(),
  saveCaseJournal: vi.fn(),
  getCaseDocumentRegistry: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: api }));

type Entry = CaseJournalRow<'enforcement'>;
const first: Entry = {
  id: 86, entryId: 13, version: 1, proceedingNumber: '12345/26/77032-ИП',
  occurredAt: '2026-09-08T03:24:15Z', createdAt: '2026-09-08T03:26:00Z', status: 'opened',
  action: 'Возбуждено исполнительное производство', department: 'Отдел судебных приставов',
  officer: 'Пристав А.', debtor: 'Должник Б.', amount: 9999.99, balance: 9999.99,
  documentId: 56, documentName: 'Постановление.pdf', authorName: 'Юрист В.', note: 'Первая запись',
};
const latest: Entry = {
  ...first, id: 91, version: 2, occurredAt: '2026-09-11T03:24:00Z', createdAt: '2026-09-11T03:30:00Z',
  action: 'Получено уведомление о частичном исполнении', status: 'partial', balance: 123.45,
  note: null, documentId: null, documentName: null,
};
const props = { caseId: 42, canEdit: true, timeZoneId: 'Asia/Novosibirsk' };
const page = (...items: Entry[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const button = (name: string) => screen.getByRole('button', { name });
const textbox = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const fill = (name: string, value: string) => fireEvent.change(textbox(name), { target: { value } });
const setTime = (value: string) => fireEvent.change(screen.getByLabelText('Дата и время события'), { target: { value } });
const save = () => fireEvent.click(button('Сохранить запись'));

function choose(name: RegExp, value: string) {
  fireEvent.click(screen.getByRole('combobox', { name }));
  fireEvent.click(screen.getByRole('option', { name: value }));
}

async function expand(row: Entry) {
  const title = await screen.findByText(row.action);
  fireEvent.click(title.closest('button')!);
  return within(title.closest('li')!);
}

async function append() {
  render(<CaseEnforcementJournal {...props} />);
  const item = await expand(first);
  fireEvent.click(item.getByRole('button', { name: 'Добавить событие' }));
}

describe('Журнал ФССП в карточке дела', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  beforeEach(() => {
    session = documentCopyTestSession();
    vi.resetAllMocks();
    api.getCaseJournal.mockResolvedValue(page(first));
  });
  afterEach(() => session.restore());

  it('distinguishes loading, failure and an empty register even when a writ was submitted', async () => {
    api.getCaseJournal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page());
    render(<CaseEnforcementJournal {...props} writSubmittedAt="2026-09-04" />);
    expect(screen.getByRole('status').textContent).toContain('Загрузка');
    expect(screen.queryByText(/пока нет записей/)).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(/пока нет записей/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(button('Повторить загрузку'));
    expect(await screen.findByText('По делу пока нет записей ФССП.')).toBe(screen.getByRole('status'));
    expect(screen.getByText(/Исполнительный лист подан в ФССП 04.09.2026/).textContent).toContain('вручную');
    expect(screen.queryByText(first.action)).toBeNull();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('keeps the loading status element when a confirmed empty register is received', async () => {
    let resolve!: (value: ReturnType<typeof page>) => void;
    api.getCaseJournal.mockReturnValueOnce(new Promise<ReturnType<typeof page>>(done => { resolve = done; }));
    render(<CaseEnforcementJournal {...props} />);
    const status = screen.getByRole('status');
    const search = screen.getByRole('searchbox');
    search.focus();
    expect(status.textContent).toBe('Загрузка журнала ФССП…');
    expect(screen.queryByText('По делу пока нет записей ФССП.')).toBeNull();
    await act(async () => { resolve(page()); });
    expect(await screen.findByText('По делу пока нет записей ФССП.')).toBe(status);
    expect(screen.getAllByRole('status')).toEqual([status]);
    expect(document.activeElement).toBe(search);
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('uses the existing empty result wording for a confirmed all-events filter', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValueOnce({ ...page(), allEvents: true });
    render(<CaseEnforcementJournal {...props} />);
    expect(await screen.findByText(first.action)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    const filter = screen.getByRole('checkbox', { name: 'Все события' }) as HTMLInputElement;
    filter.focus();
    fireEvent.click(filter);
    expect(await screen.findByText('По выбранным условиям записей нет.')).toBe(screen.getByRole('status'));
    expect(filter.checked).toBe(true);
    expect(document.activeElement).toBe(filter);
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2]).toMatchObject({ allEvents: true, page: 1 });
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('announces an empty history without treating it as an empty register', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValueOnce(page());
    render(<CaseEnforcementJournal {...props} canEdit={false} />);
    const item = await expand(first);
    fireEvent.click(item.getByRole('button', { name: 'История производства' }));
    expect(await screen.findByText('Нет доступных событий производства.')).toBe(screen.getByRole('status'));
    expect(screen.queryByText('По делу пока нет записей ФССП.')).toBeNull();
    expect(button('К журналу')).toBeTruthy();
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2]).toMatchObject({ entryId: first.entryId, page: 1 });
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('keeps denied reads as an alert, not a confirmed empty read result', async () => {
    api.getCaseJournal.mockRejectedValueOnce(new Error('HTTP 403 - Forbidden'));
    render(<CaseEnforcementJournal {...props} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/пока нет записей|условиям записей нет|Нет доступных событий/)).toBeNull();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('VIS-08 keeps each disclosure target but removes the collapsed event details and actions', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(latest)).mockResolvedValueOnce({ ...page(latest, first), allEvents: true });
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText(latest.action);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Все события' }));
    const trigger = (await screen.findByText(first.action)).closest('button')!;
    const id = trigger.getAttribute('aria-controls')!;
    const details = document.getElementById(id)!;
    expect(details.hidden).toBe(true);
    expect(details.childElementCount).toBe(0);
    expect(screen.getByText(latest.action).closest('button')!.getAttribute('aria-controls')).not.toBe(id);
    trigger.focus();
    fireEvent.click(trigger);
    expect(details.hidden).toBe(false);
    expect(within(details).getByText(first.debtor)).toBeTruthy();
    expect(within(details).queryByRole('button', { name: 'Добавить событие' })).toBeNull();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(document.getElementById(id)).toBe(details);
    expect(details.hidden).toBe(true);
    expect(details.childElementCount).toBe(0);
    expect(api.getCaseJournal).toHaveBeenCalledTimes(2);
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('renders separate proceedings, local times and documents, with history available to a reader', async () => {
    const other: Entry = { ...first, id: 95, entryId: 17, proceedingNumber: '002/26', status: 'terminated', action: 'Прекращено по заявлению' };
    api.getCaseJournal.mockResolvedValueOnce(page(latest, other)).mockResolvedValueOnce(page(latest, first));
    render(<CaseEnforcementJournal {...props} canEdit={false} />);
    const row = await expand(latest);
    expect(row.getByText(/11.09.2026, 10:24/)).toBeTruthy();
    expect(row.getByText(/123,45/)).toBeTruthy();
    expect(row.getByText(latest.debtor)).toBeTruthy();
    expect(screen.getByText(other.action).closest('li')?.textContent).toContain('Прекращено');
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
    expect(screen.queryByText(first.action)).toBeNull();
    fireEvent.click(row.getByRole('button', { name: 'История производства' }));
    expect(await screen.findByText(first.action)).toBeTruthy();
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(42, 'enforcement', expect.objectContaining({ entryId: 13, page: 1 }), expect.any(AbortSignal));
    expect(screen.queryByText(other.action)).toBeNull();
    expect(button('Скачать Постановление.pdf')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
    fireEvent.click(button('К журналу'));
    await screen.findByRole('searchbox');
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(42, 'enforcement', expect.objectContaining({ entryId: undefined }), expect.any(AbortSignal));
  });

  it('shows previous events across proceedings without allowing a stale balance to be reused', async () => {
    const events = { ...page(latest, first), allEvents: true };
    api.getCaseJournal.mockResolvedValueOnce(page(latest)).mockResolvedValueOnce(events)
      .mockResolvedValueOnce(page(latest, first)).mockResolvedValueOnce(events).mockResolvedValueOnce(page(latest));
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText(latest.action);
    const toggle = () => screen.getByRole('checkbox', { name: 'Все события' }) as HTMLInputElement;
    fireEvent.click(toggle());
    const item = await expand(first);
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2]).toMatchObject({ allEvents: true, page: 1 });
    expect(screen.getByText(latest.action)).toBeTruthy();
    expect(screen.getByText(/Статус и остаток показаны на дату события/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
    fireEvent.click(item.getByRole('button', { name: 'История производства' }));
    await screen.findByText(first.action);
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2].entryId).toBe(first.entryId);
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2].allEvents).toBeUndefined();
    fireEvent.click(button('К журналу'));
    await screen.findByText(first.action);
    expect(toggle().checked).toBe(true);
    fireEvent.click(toggle());
    const current = await expand(latest);
    expect(screen.queryByText(first.action)).toBeNull();
    expect(current.getByRole('button', { name: 'Добавить событие' })).toBeTruthy();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('does not pass off a response from a server that ignores the events filter as the full journal', async () => {
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText(first.action);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Все события' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(first.action)).toBeNull();
    api.getCaseJournal.mockResolvedValueOnce({ ...page(latest, first), allEvents: true });
    fireEvent.click(button('Повторить загрузку'));
    expect(await screen.findByText(latest.action)).toBeTruthy();
    expect(screen.getByText(first.action)).toBeTruthy();
  });

  it('keeps expanded proceedings while folded and restores the journal without a second request', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(latest));
    render(<CaseEnforcementJournal {...props} canEdit={false} />);
    await expand(latest);
    fireEvent.click(button('Свернуть раздел «Журнал ФССП»'));
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(button('Развернуть раздел «Журнал ФССП»'));
    expect(button('История производства')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
    expect(api.getCaseJournal).toHaveBeenCalledOnce();
  });

  it.each([
    { amount: 1_000_000_000_000 },
    { balance: 0.001 },
    { balance: -0.01 },
    { balance: 0 },
    { balance: latest.amount },
    { proceedingNumber: ' ' },
    { action: '' },
    { occurredAt: '2026-02-30T03:24:00Z' },
  ])('CRT-08 rejects a malformed partial event %o', async fields => {
    api.getCaseJournal.mockResolvedValueOnce(page({ ...latest, ...fields }));
    render(<CaseEnforcementJournal {...props} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(latest.action)).toBeNull();
    expect(button('Добавить производство')).toHaveProperty('disabled', true);
  });

  it('CRT-08 accepts zero and the maximum amount and keeps sub-millisecond ordering', async () => {
    const newer: Entry = {
      ...latest, amount: 999999999999.99, balance: 0.29, occurredAt: '2026-09-08T03:24:15.000001Z',
    };
    const older: Entry = {
      ...first, id: newer.id + 1, entryId: 35, proceedingNumber: '321/26', amount: 0, balance: 0, status: 'completed',
    };
    api.getCaseJournal.mockResolvedValueOnce(page(newer, older));
    render(<CaseEnforcementJournal {...props} />);
    expect(await screen.findByText(newer.action)).toBeTruthy();
    expect(screen.getByText(older.action)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('CRT-08 rejects two versions of one proceeding in the current list', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(latest, first));
    render(<CaseEnforcementJournal {...props} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(latest.action)).toBeNull();
    expect(screen.queryByText(first.action)).toBeNull();
  });

  it('CRT-08 rejects repeated entry and version pairs even with different event IDs', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(latest))
      .mockResolvedValueOnce({ ...page({ ...first, id: first.id + 1 }, first), allEvents: true });
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText(latest.action);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Все события' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(first.action)).toBeNull();
  });

  it('CRT-08 rejects a history page in ascending revision order', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(latest)).mockResolvedValueOnce(page(first, latest));
    render(<CaseEnforcementJournal {...props} />);
    const item = await expand(latest);
    fireEvent.click(item.getByRole('button', { name: 'История производства' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(first.action)).toBeNull();
    expect(screen.queryByText(latest.action)).toBeNull();
  });

  it('CRT-08 rejects a list that ignores status or event order', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValueOnce(page(latest))
      .mockResolvedValueOnce(page({ ...first, id: first.id + 1, entryId: 15, proceedingNumber: '15/26' }, first));
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText(first.action);
    choose(/^Фильтр по статусу производства/, 'Возбуждено');
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(latest.action)).toBeNull();
    choose(/^Порядок событий/, 'Сначала старые');
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить');
    expect(screen.queryByText(first.action)).toBeNull();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('uses the server for pagination, ordering, status and search and returns to page one when filtering', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ ...first, id: 29 - i, entryId: i + 100, proceedingNumber: String(i) }));
    api.getCaseJournal.mockResolvedValueOnce({ ...page(...items), total: 21 })
      .mockResolvedValueOnce({ ...page(latest), total: 21, page: 2 }).mockResolvedValue(page());
    render(<CaseEnforcementJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    expect(await screen.findByText(latest.action)).toBeTruthy();
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(42, 'enforcement', expect.objectContaining({ page: 2, pageSize: 20 }), expect.any(AbortSignal));
    choose(/^Фильтр по статусу производства/, 'Частично исполнено');
    choose(/^Порядок событий/, 'Сначала старые');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  77032  ' } });
    expect(screen.queryByText(latest.action)).toBeNull();
    expect(await screen.findByText('По выбранным условиям записей нет.')).toBe(screen.getByRole('status'));
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(42, 'enforcement',
      expect.objectContaining({ page: 1, pageSize: 20, status: 'partial', search: '77032', order: 'asc' }), expect.any(AbortSignal));
  });

  it('opens the official search without disclosing any case data and prefills only a new local draft', async () => {
    api.getCaseJournal.mockResolvedValue(page());
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText('По делу пока нет записей ФССП.');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '№ 12345 / 26 / 00001–ип' } });
    await screen.findByText('По выбранным условиям записей нет.');
    const link = screen.getByRole('link', { name: 'Проверить на сайте ФССП' });
    expect(link.getAttribute('href')).toBe('https://fssp.gov.ru/iss/ip/');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    fireEvent.click(button('Добавить по введённому номеру'));
    expect(textbox('Номер исполнительного производства').value).toBe('12345/26/00001-ИП');
    expect(textbox('Номер исполнительного производства').readOnly).toBe(false);
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('waits for server search and offers no prefilled duplicate for a match beyond the displayed page', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ ...first, id: 29 - i, entryId: i + 100, proceedingNumber: String(i) }));
    api.getCaseJournal.mockResolvedValueOnce({ ...page(...items), total: 21 }).mockResolvedValueOnce(page(latest));
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByRole('button', { name: 'Вперёд' });
    const search = '№ 12345 / 26 / 77032–ип';
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: search } });
    expect(screen.queryByRole('button', { name: 'Добавить по введённому номеру' })).toBeNull();
    await screen.findByText(latest.action);
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(42, 'enforcement',
      expect.objectContaining({ search, page: 1 }), expect.any(AbortSignal));
    expect(screen.queryByRole('button', { name: 'Добавить по введённому номеру' })).toBeNull();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('keeps source checks available to readers without enabling creation', async () => {
    api.getCaseJournal.mockResolvedValue(page());
    render(<CaseEnforcementJournal {...props} canEdit={false} />);
    await screen.findByText('По делу пока нет записей ФССП.');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '12345/26/00001-ИП' } });
    await screen.findByText('По выбранным условиям записей нет.');
    expect(screen.getByRole('link', { name: 'Проверить на сайте ФССП' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
  });

  it('creates a manual entry with an explicitly chosen document and an unambiguous local date', async () => {
    const created = { ...first, occurredAt: '2026-09-08T03:24:00Z', officer: null, note: null };
    api.getCaseJournal.mockResolvedValueOnce(page()).mockResolvedValue(page(created));
    api.getCaseDocumentRegistry.mockResolvedValue({
      items: [{ id: 56, clientCaseId: 42, originalFileName: 'Постановление.pdf', documentType: 'Постановление', version: 1 }],
      page: 1, pageSize: 10, total: 1,
    });
    api.saveCaseJournal.mockResolvedValue(created);
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText('По делу пока нет записей ФССП.');
    fireEvent.click(button('Добавить производство'));
    save();
    expect(screen.getByRole('alert').textContent).toContain('Укажите номер');
    fill('Номер исполнительного производства', first.proceedingNumber);
    fill('Подразделение ФССП', first.department);
    fill('Должник', first.debtor);
    fill('Сумма взыскания, ₽', '9999,99');
    fill('Остаток долга, ₽', '9999.99');
    fill('Действие', `  ${first.action}  `);
    setTime('2026-09-08T10:24');
    expect(api.getCaseDocumentRegistry).not.toHaveBeenCalled();
    fireEvent.click(button('Выбрать документ'));
    fireEvent.click(await screen.findByText('Постановление.pdf'));
    save();
    expect(await screen.findByText(first.action)).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
    expect(api.saveCaseJournal).toHaveBeenCalledWith(42, 'enforcement', {
      proceedingNumber: first.proceedingNumber, department: first.department, debtor: first.debtor, officer: null,
      amount: 9999.99, balance: 9999.99, action: first.action, status: 'opened', note: null, documentId: 56,
      occurredAt: '2026-09-08T03:24:00.000Z', operationId: expect.any(String),
    }, expect.any(AbortSignal));
  });

  it.each(['same', 'newer', 'replaced', 'missing', 'denied', 'cancel'] as const)(
    'CRT-08 rechecks an interrupted append after reconnect (%s)', async outcome => {
      const retainedAttempt = { current: null };
      api.saveCaseJournal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(latest);
      const journal = <CaseEnforcementJournal {...props} retainedAttempt={retainedAttempt} />;
      const view = render(journal);
      fireEvent.click((await expand(first)).getByRole('button', { name: 'Добавить событие' }));
      choose(/^Статус производства/, 'Частично исполнено');
      fill('Остаток долга, ₽', '123,45');
      fill('Действие', latest.action);
      setTime('2026-09-11T10:24');
      save();
      await screen.findByText(/Сохранение не подтверждено/);
      const original = api.saveCaseJournal.mock.calls[0][2];
      if (outcome === 'cancel') fireEvent.click(button('Отмена'));
      view.unmount();
      if (outcome === 'denied') api.getCaseJournal.mockRejectedValueOnce({ status: 403 });
      if (outcome === 'replaced') api.getCaseJournal.mockResolvedValueOnce(page({ ...first, id: 101 }));
      if (outcome === 'newer') api.getCaseJournal.mockResolvedValueOnce(page(latest));
      if (outcome === 'missing') api.getCaseJournal.mockResolvedValueOnce(page());
      render(journal);
      expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
      if (outcome === 'cancel') await screen.findByText(first.action);
      else if (outcome === 'denied') await screen.findByRole('alert');
      else await screen.findByText(/Сохранение по производству/);
      expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
      if (outcome === 'same') {
        api.getCaseJournal.mockResolvedValueOnce(page(latest));
        fireEvent.click(button('Повторить сохранение'));
        expect(await screen.findByText('Запись добавлена в журнал ФССП.')).toBeTruthy();
        expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
        expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(original);
      } else {
        expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
        if (outcome === 'cancel' || outcome === 'denied') expect(document.body.textContent).not.toContain(latest.action);
        else fireEvent.click(button('Сверка завершена'));
      }
      await waitFor(() => expect(retainedAttempt.current).toBeNull());
    },
  );

  it('appends from the last version without carrying over an unrelated action, note or file', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValueOnce(page(latest));
    api.saveCaseJournal.mockResolvedValue(latest);
    await append();
    expect(textbox('Номер исполнительного производства').readOnly).toBe(true);
    expect(textbox('Судебный пристав').value).toBe(first.officer);
    expect(textbox('Остаток долга, ₽').value).toBe('9999.99');
    expect(textbox('Действие').value).toBe('');
    expect(textbox('Описание события').value).toBe('');
    choose(/^Статус производства/, 'Частично исполнено');
    fill('Остаток долга, ₽', '123,45');
    fill('Действие', latest.action);
    setTime('2026-09-11T10:24');
    save();
    expect(await screen.findByText(latest.action)).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledWith(42, 'enforcement', {
      entryId: first.entryId, expectedVersion: 1, proceedingNumber: first.proceedingNumber, department: first.department,
      debtor: first.debtor, officer: first.officer, amount: 9999.99, balance: 123.45, status: 'partial', action: latest.action,
      occurredAt: '2026-09-11T03:24:00.000Z', note: null, documentId: null, operationId: expect.any(String),
    }, expect.any(AbortSignal));
  });

  it('rejects out-of-order events, bad monetary values and impossible partial balances before a write', async () => {
    await append();
    fill('Действие', latest.action);
    choose(/^Статус производства/, 'Частично исполнено');
    setTime('2026-09-08T10:23');
    save();
    expect(screen.getByRole('alert').textContent).toContain('раньше предыдущего');
    setTime('2026-09-08T10:24');
    for (const value of ['', '-1', '1,234', '1e3', '1000000000000']) {
      fill('Остаток долга, ₽', value);
      save();
      expect(screen.getByRole('alert').textContent).toContain('с точностью до копеек');
    }
    fill('Остаток долга, ₽', '10000');
    save();
    expect(screen.getByRole('alert').textContent).toContain('не может превышать');
    for (const value of ['0', '9999,99']) {
      fill('Остаток долга, ₽', value);
      save();
      expect(screen.getByRole('alert').textContent).toContain('При частичном исполнении');
    }
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it.each([
    { proceedingNumber: '987/26/77032-ИП' },
    { department: 'Другое подразделение' },
    { debtor: 'Другой должник' },
    { officer: null },
    { action: 'Иное действие' },
    { note: 'Чужое основание' },
    { amount: 10000 },
    { balance: 9999.98 },
    { occurredAt: '2026-09-08T03:24:15.000001Z' },
    { documentId: 89, documentName: 'Другой документ.pdf' },
  ])('CRT-08 retains the draft and key when the saved event differs in %o', async mismatch => {
    const accepted: Entry = { ...first, id: 92, version: 2, action: 'Запрос', note: null, documentId: null, documentName: null };
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValue(page(accepted));
    api.saveCaseJournal.mockResolvedValueOnce({ ...accepted, ...mismatch }).mockResolvedValueOnce(accepted);
    await append();
    fill('Действие', accepted.action);
    setTime('2026-09-08T10:24');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Сохранение не подтверждено');
    expect(screen.queryByText('Запись добавлена в журнал ФССП.')).toBeNull();
    expect(textbox('Действие').value).toBe(accepted.action);
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
    save();
    expect(await screen.findByText('Запись добавлена в журнал ФССП.')).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(api.saveCaseJournal.mock.calls[0][2]);
  });

  it('CRT-08 checks a new proceeding and its document without rewriting the number or comparing date strings', async () => {
    const accepted: Entry = {
      ...first, proceedingNumber: '№ 123 / 26 / 54001–ип', occurredAt: '2026-09-08T10:24:00.0000000+07:00',
      officer: undefined, note: null,
    };
    api.getCaseJournal.mockResolvedValueOnce(page()).mockResolvedValue(page(accepted));
    api.getCaseDocumentRegistry.mockResolvedValue({
      items: [{ id: 56, clientCaseId: 42, originalFileName: 'Постановление.pdf', documentType: 'Постановление', version: 1 }],
      page: 1, pageSize: 10, total: 1,
    });
    api.saveCaseJournal.mockResolvedValueOnce({ ...accepted, proceedingNumber: '123/26/54001-ИП' })
      .mockResolvedValueOnce({ ...accepted, documentId: null, documentName: null })
      .mockResolvedValueOnce(accepted);
    render(<CaseEnforcementJournal {...props} />);
    await screen.findByText('По делу пока нет записей ФССП.');
    fireEvent.click(button('Добавить производство'));
    fill('Номер исполнительного производства', `  ${accepted.proceedingNumber}  `);
    fill('Подразделение ФССП', first.department);
    fill('Должник', first.debtor);
    fill('Сумма взыскания, ₽', '9999,99');
    fill('Остаток долга, ₽', '9999.99');
    fill('Действие', `  ${first.action}  `);
    setTime('2026-09-08T10:24');
    fireEvent.click(button('Выбрать документ'));
    fireEvent.click(await screen.findByText('Постановление.pdf'));
    for (const count of [1, 2]) {
      save();
      expect((await screen.findByRole('alert')).textContent).toContain('Сохранение не подтверждено');
      expect(api.saveCaseJournal).toHaveBeenCalledTimes(count);
      expect(screen.queryByText('Запись добавлена в журнал ФССП.')).toBeNull();
    }
    save();
    expect(await screen.findByText('Запись добавлена в журнал ФССП.')).toBeTruthy();
    const command = api.saveCaseJournal.mock.calls[0][2];
    expect(command).toMatchObject({ proceedingNumber: accepted.proceedingNumber, documentId: 56,
      occurredAt: '2026-09-08T03:24:00.000Z', operationId: expect.any(String) });
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(command);
    expect(api.saveCaseJournal.mock.calls[2][2]).toEqual(command);
  });

  it('keeps the balance on closure, preserves the recorded seconds and retries a lost response with the same key', async () => {
    const action = 'Окончено без поступления денег';
    api.saveCaseJournal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...latest, action, status: 'completed', balance: first.balance, occurredAt: first.occurredAt });
    await append();
    fill('Действие', action);
    choose(/^Статус производства/, 'Окончено');
    setTime('2026-09-08T10:24');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Сохранение не подтверждено');
    expect(textbox('Действие').value).toBe(action);
    save();
    expect(await screen.findByText('Запись добавлена в журнал ФССП.')).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    const request = api.saveCaseJournal.mock.calls[0][2];
    expect(request).toMatchObject({ occurredAt: '2026-09-08T03:24:15.000Z', status: 'completed', balance: first.balance, operationId: expect.any(String) });
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(request);
  });

  it('VIS-08 blocks clicks and form submission until a failed conflict refresh confirms the original row', async () => {
    let rejectRead!: (error: Error) => void;
    const checking = new Promise<ReturnType<typeof page>>((_, reject) => { rejectRead = reject; });
    const action = 'Отправлен запрос';
    const updated = { ...first, id: 92, version: 2, action, note: null, documentId: null, documentName: null };
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockReturnValueOnce(checking)
      .mockResolvedValueOnce(page(first)).mockResolvedValue(page(updated));
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Проверьте данные.')).mockResolvedValueOnce(updated);
    await append();
    fill('Действие', action);
    setTime('2026-09-08T10:24');
    save();
    expect(await screen.findByText('Сверяем данные с журналом ФССП…')).toBeTruthy();
    const form = screen.getByRole('form', { name: 'Новое событие' });
    const expectBlocked = () => {
      expect(button('Сохранить запись')).toHaveProperty('disabled', true);
      expect(textbox('Действие').value).toBe(action);
      save();
      fireEvent.submit(form);
      expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
    };
    expectBlocked();
    await act(async () => { rejectRead(new Error('offline')); });
    expect(await screen.findByText(/Перед сохранением повторите загрузку журнала/)).toBeTruthy();
    expectBlocked();
    fireEvent.click(button('Повторить загрузку'));
    await waitFor(() => expect(button('Сохранить запись')).toHaveProperty('disabled', false));
    expect(textbox('Действие').value).toBe(action);
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
    save();
    expect(await screen.findByText('Запись добавлена в журнал ФССП.')).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    const original = api.saveCaseJournal.mock.calls[0][2];
    expect(original).toMatchObject({ action, expectedVersion: first.version, entryId: first.entryId, operationId: expect.any(String) });
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(original);
  });

  it.each(['missing', 'replaced'])('VIS-08 keeps an append blocked after a conflict when its original row is %s', async scenario => {
    api.getCaseJournal.mockResolvedValueOnce(page(first))
      .mockResolvedValueOnce(scenario === 'missing' ? page() : page({ ...first, id: 92 }));
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Проверьте данные.'));
    await append();
    fill('Действие', 'Черновик запроса');
    save();
    expect(await screen.findByText(/Данные производства изменились/)).toBeTruthy();
    expect(button('Сохранить запись')).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('form', { name: 'Новое событие' }));
    expect(textbox('Действие').value).toBe('Черновик запроса');
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
  });

  it('preserves the user draft on conflict but does not silently replace the expected version', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValue(page(latest));
    api.saveCaseJournal.mockRejectedValue(new Error('HTTP 409 - Производство изменено другим сотрудником.'));
    await append();
    fill('Действие', 'Отправлен запрос');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('другим сотрудником');
    expect(textbox('Действие').value).toBe('Отправлен запрос');
    await waitFor(() => expect((button('Сохранить запись') as HTMLButtonElement).disabled).toBe(true));
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Отмена'));
    expect(await screen.findByText(latest.action)).toBeTruthy();
    expect(screen.queryByText(first.action)).toBeNull();
  });

  it('hides the full draft, writ and proceeding data when write access is revoked', async () => {
    api.saveCaseJournal.mockRejectedValue(new Error('HTTP 403 - Forbidden'));
    render(<CaseEnforcementJournal {...props} writSubmittedAt="2026-09-04" />);
    const row = await expand(first);
    fireEvent.click(row.getByRole('button', { name: 'Добавить событие' }));
    fill('Действие', 'Отправлен запрос');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(screen.queryByText(/Исполнительный лист подан/)).toBeNull();
    expect(screen.queryByDisplayValue(first.debtor)).toBeNull();
    expect(screen.queryByText(first.action)).toBeNull();
    expect(screen.queryByRole('button', { name: /Добавить|Сохранить/ })).toBeNull();
  });

  it('discards the previous editor and its pending write when switching cases', async () => {
    const result = new Promise<Entry>(() => {});
    api.getCaseJournal.mockResolvedValueOnce(page(first)).mockResolvedValueOnce(page());
    api.saveCaseJournal.mockReturnValue(result);
    const view = render(<CaseEnforcementJournal {...props} />);
    const item = await expand(first);
    fireEvent.click(item.getByRole('button', { name: 'Добавить событие' }));
    fill('Действие', 'Проверка доступа');
    save();
    await waitFor(() => expect(api.saveCaseJournal).toHaveBeenCalledTimes(1));
    expect((button('Сохранение…') as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<CaseEnforcementJournal {...props} caseId={53} canEdit={false} />);
    expect(api.saveCaseJournal.mock.calls[0][3].aborted).toBe(true);
    expect(await screen.findByText('По делу пока нет записей ФССП.')).toBeTruthy();
    expect(screen.queryByDisplayValue('Проверка доступа')).toBeNull();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
  });
});
