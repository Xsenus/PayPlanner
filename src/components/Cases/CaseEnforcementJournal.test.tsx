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

  it('uses the server for pagination, ordering, status and search and returns to page one when filtering', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ ...first, id: i + 10, entryId: i + 100, proceedingNumber: String(i) }));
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
    const items = Array.from({ length: 20 }, (_, i) => ({ ...first, id: i + 10, entryId: i + 100, proceedingNumber: String(i) }));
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
    api.getCaseJournal.mockResolvedValueOnce(page());
    api.getCaseDocumentRegistry.mockResolvedValue({
      items: [{ id: 56, clientCaseId: 42, originalFileName: 'Постановление.pdf', documentType: 'Постановление', version: 1 }],
      page: 1, pageSize: 10, total: 1,
    });
    api.saveCaseJournal.mockResolvedValue(first);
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

  it('keeps the balance on closure, preserves the recorded seconds and retries a lost response with the same key', async () => {
    const action = 'Окончено без поступления денег';
    api.saveCaseJournal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...latest, action, status: 'completed', balance: first.balance });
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
