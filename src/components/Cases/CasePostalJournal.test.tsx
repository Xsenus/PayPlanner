import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseJournalDraft, CaseJournalQuery, CaseJournalRow } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { CasePostalJournal } from './CasePostalJournal';

const api = vi.hoisted(() => ({
  getCaseJournal: vi.fn(),
  saveCaseJournal: vi.fn(),
  getCaseDocumentRegistry: vi.fn(),
  downloadCaseDocument: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: api }));

type Row = CaseJournalRow<'postal'>;
const props = { caseId: 15, canEdit: true, timeZoneId: 'Asia/Novosibirsk' };
const letter: Row = {
  id: 62, entryId: 41, version: 2, direction: 'incoming', itemType: 'letter',
  occurredAt: '2026-09-05T07:22:15Z', createdAt: '2026-09-05T08:23:43Z',
  correspondent: 'АО «ТБанк»', subject: 'Ответ на претензию', trackingNumber: 'RA123456789RU',
  status: 'received', note: 'Получено под подпись', authorName: 'Алексей С.',
  documentId: 90, documentName: 'Ответ.pdf',
};
const packet: Row = {
  id: 70, entryId: 70, version: 1, direction: 'outgoing', itemType: 'packet',
  occurredAt: '2026-09-08T23:15:00', createdAt: '2026-09-09T02:18:12Z',
  correspondent: 'Арбитражный суд', subject: 'Заявление и документы', status: 'sent',
};
const tracked: Row = {
  id: 83, entryId: 81, version: 3, direction: 'unspecified', itemType: 'unspecified',
  occurredAt: '2026-09-05T07:22:15.365Z', createdAt: '2026-09-06T08:23:43Z',
  correspondent: '', subject: '', trackingNumber: '00123456789012', status: 'transit',
  note: 'Прибыло в сортировочный центр', authorName: 'Почта России',
};
const page = (items: Row[], current = 1, total = items.length) => ({ items, total, page: current, pageSize: 20 });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
function select(name: string, value: string) {
  fireEvent.click(screen.getByRole('combobox', { name: new RegExp(`^${name}\\.`) }));
  fireEvent.click(screen.getByRole('option', { name: value }));
}

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => {
  session = documentCopyTestSession();
  vi.resetAllMocks();
  api.getCaseJournal.mockResolvedValue(page([letter, packet]));
  api.saveCaseJournal.mockImplementation(async (_caseId, _kind, draft: CaseJournalDraft<'postal'>) => ({
    ...draft, id: 120, entryId: draft.entryId ?? 120, version: (draft.expectedVersion ?? 0) + 1,
    createdAt: '2026-12-10T09:45:00Z',
  }));
});
afterEach(() => session.restore());

async function add() {
  render(<CasePostalJournal {...props} />);
  await screen.findByText('Входящее письмо');
  fireEvent.click(button('Добавить отправление'));
  change('Отправитель', '  Отдел контроля  ');
  change('Тема или содержание', '  Уведомление  ');
}

async function editLetter() {
  render(<CasePostalJournal {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: /Входящее письмо/ }));
  fireEvent.click(button('Изменить статус'));
}

async function editTracked(row = tracked) {
  api.getCaseJournal.mockResolvedValue({ ...page([row]), trackingAvailable: true });
  render(<CasePostalJournal {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: /00123456789012/ }));
  fireEvent.click(button('Изменить сведения'));
}

function fillUntrackedLetter() {
  fireEvent.click(button('Добавить отправление'));
  change('Отправитель', 'Отдел контроля');
  change('Тема или содержание', 'Заявление без трек-номера');
  change('Дата и время события', '2026-09-09T13:07');
  change('Комментарий', 'Передано лично');
}

async function disconnectUntrackedLetter(mode: 'pending' | 'network') {
  const retainedAttempt = { current: null };
  const view = render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
  await screen.findByText('Входящее письмо');
  fillUntrackedLetter();
  if (mode === 'pending') api.saveCaseJournal.mockReturnValueOnce(new Promise<Row>(() => {}));
  else api.saveCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
  fireEvent.click(button('Сохранить отправление'));
  if (mode === 'network') await screen.findByText(/Сохранение не подтверждено/);
  expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  const [, , payload, signal] = api.saveCaseJournal.mock.calls[0];
  expect(payload).toMatchObject({
    operationId: expect.any(String), trackingNumber: null, itemType: 'letter',
    subject: 'Заявление без трек-номера', occurredAt: '2026-09-09T06:07:00.000Z', note: 'Передано лично',
  });
  const original = { ...payload };
  view.unmount();
  if (mode === 'pending') expect(signal.aborted).toBe(true);
  return { retainedAttempt, original };
}

function expectNewLetterBlocked() {
  const addButton = screen.queryByRole('button', { name: 'Добавить отправление' });
  if (addButton) expect(addButton).toHaveProperty('disabled', true);
  expect(screen.queryByRole('form', { name: 'Новое отправление' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Добавить по трек-номеру' })).toBeNull();
}

describe('Пауза отслеживания Почты России', () => {
  const paused = { ...tracked, id: 84, version: 4, trackingPaused: true };

  it.each(['tracking', 'accepted', 'transit', 'ready', 'failedAttempt', 'returning'] as const)(
    'из строки %s сохраняет все данные без открытия редактора', async status => {
      const row = { ...letter, status, occurredAt: '2026-09-05T07:22:15.365721Z' };
      api.getCaseJournal.mockResolvedValueOnce(page([row]))
        .mockResolvedValueOnce(page([{ ...row, id: 72, version: 3, trackingPaused: true }]));
      render(<CasePostalJournal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Не отслеживать' }));
      await screen.findByText('Отслеживание остановлено');
      expect(screen.queryByRole('form')).toBeNull();
      expect(api.saveCaseJournal).toHaveBeenCalledExactlyOnceWith(props.caseId, 'postal', {
        operationId: expect.any(String), entryId: row.entryId, expectedVersion: row.version, status, trackingPaused: true,
        occurredAt: row.occurredAt, note: row.note, documentId: row.documentId, trackingNumber: row.trackingNumber,
        itemType: row.itemType, direction: row.direction, correspondent: row.correspondent, subject: row.subject,
      }, expect.any(AbortSignal));
    });

  it('оставляет фильтр, сортировку и страницу при изменении режима', async () => {
    api.getCaseJournal.mockImplementation(async (_caseId, _kind, query: CaseJournalQuery) =>
      page([api.saveCaseJournal.mock.calls.length ? paused : tracked], query.page, 21));
    render(<CasePostalJournal {...props} />);
    await screen.findByRole('button', { name: 'Не отслеживать' });
    select('Фильтр по статусу', 'В пути');
    select('Сортировка по дате', 'Сначала старые');
    change('Поиск по отправлениям', '001234');
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Не отслеживать' }));
    await screen.findByText('Отслеживание остановлено');
    expect(button(/00123456789012/).textContent).toContain('В пути');
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2]).toMatchObject({
      search: '001234', order: 'asc', status: 'transit', page: 2,
    });
  });

  it('не предлагает паузу читателю, для ручных и завершённых записей', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page([
      { ...tracked, status: 'delivered' }, { ...tracked, id: 84, entryId: 84, status: 'returned' }, letter, packet,
    ])).mockResolvedValueOnce(page([paused, { ...tracked, entryId: 85 }]));
    const view = render(<CasePostalJournal {...props} />);
    await screen.findByText('Входящее письмо');
    expect(screen.queryByRole('button', { name: /Не отслеживать|Возобновить отслеживание/ })).toBeNull();
    view.rerender(<CasePostalJournal {...props} canEdit={false} />);
    await screen.findByText('Отслеживание остановлено');
    expect(screen.queryByRole('button', { name: /Не отслеживать|Возобновить отслеживание/ })).toBeNull();
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
  });

  it('позволяет перейти из паузы в ручной режим отдельно от возобновления', async () => {
    await editTracked({ ...paused, direction: 'incoming', itemType: 'letter', correspondent: 'Суд', subject: 'Ответ' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Использовать статус Почты России' }));
    select('Статус', 'Получено');
    fireEvent.click(button('Сохранить событие'));
    expect(screen.getByRole('alert').textContent).toContain('чем подтверждено получение');
    change('Подтверждение получения', 'Расписка');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText('Событие сохранено.');
    const command = api.saveCaseJournal.mock.calls[0][2];
    expect(command).toMatchObject({ entryId: tracked.entryId, expectedVersion: 4, status: 'received', note: 'Расписка' });
    expect(command).not.toHaveProperty('trackingPaused');
  });

  it.each([true, false])('не подтверждает изменение с trackingPaused=%s, если сервер не вернул признак', async trackingPaused => {
    api.getCaseJournal.mockResolvedValue(page([{ ...tracked, trackingPaused }]));
    api.saveCaseJournal.mockResolvedValueOnce({ ...tracked, id: 84, version: 4 });
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: trackingPaused ? 'Возобновить отслеживание' : 'Не отслеживать' }));
    expect((await screen.findByRole('alert')).textContent).toContain('не подтверждено');
    expect(screen.queryByText('Режим отслеживания сохранён.')).toBeNull();
    expect(button('Повторить сохранение')).toBeTruthy();
    expect(api.getCaseJournal).toHaveBeenCalledOnce();
  });

  it('защищает от двойного клика и повторяет прерванную остановку только по команде с прежним ключом', async () => {
    const retainedAttempt = { current: null };
    api.getCaseJournal.mockResolvedValueOnce(page([tracked])).mockResolvedValueOnce(page([tracked])).mockResolvedValueOnce(page([paused]));
    api.saveCaseJournal.mockReturnValueOnce(new Promise<Row>(() => {}));
    const view = render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    const pause = await screen.findByRole('button', { name: 'Не отслеживать' });
    act(() => { pause.click(); pause.click(); });
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    expect(pause).toHaveProperty('disabled', true);
    expect(button('Добавить отправление')).toHaveProperty('disabled', true);
    const [, , command, signal] = api.saveCaseJournal.mock.calls[0];
    view.unmount();
    expect(signal.aborted).toBe(true);
    render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    const retry = await screen.findByRole('button', { name: 'Повторить сохранение' });
    expect(screen.getByText(/Запрос на остановку отслеживания 00123456789012/)).toBeTruthy();
    expectNewLetterBlocked();
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await screen.findByText('Отслеживание остановлено');
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(command);
    expect(retainedAttempt.current).toBeNull();
  });

  it('отменяет повтор после потери ответа, если при сверке запись уже изменилась', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page([paused]))
      .mockResolvedValueOnce(page([{ ...tracked, id: 85, version: 5, status: 'delivered' }]));
    api.saveCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Возобновить отслеживание' }));
    await screen.findByRole('button', { name: 'Повторить сохранение' });
    fireEvent.click(button('Обновить почтовый журнал'));
    await screen.findByText(/Запись уже изменилась/);
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    fireEvent.click(button('Сверка завершена'));
    expect(screen.queryByRole('button', { name: /Не отслеживать|Возобновить отслеживание/ })).toBeNull();
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  });

  it('разрешает повтор только после сверки с видимой строкой и сохраняет ключ при ошибке сети', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page([tracked])).mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([tracked])).mockResolvedValueOnce(page([paused]));
    api.saveCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Не отслеживать' }));
    await screen.findByRole('button', { name: 'Повторить сохранение' });
    select('Фильтр по направлению', 'Входящие');
    await screen.findByText(/Найдите отправление в журнале/);
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    select('Фильтр по направлению', 'Все направления');
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить сохранение' }));
    await screen.findByText('Отслеживание остановлено');
    expect(api.saveCaseJournal.mock.calls[1][2]).toEqual(api.saveCaseJournal.mock.calls[0][2]);
  });

  it.each([400, 403, 409])('не оставляет команду для повтора при отказе HTTP %s', async status => {
    const retainedAttempt = { current: null };
    api.getCaseJournal.mockResolvedValueOnce(page([tracked])).mockResolvedValueOnce(page([paused]));
    api.saveCaseJournal.mockRejectedValueOnce(new Error(`HTTP ${status} - Проверьте актуальную запись.`));
    render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Не отслеживать' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('Режим отслеживания сохранён.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    expect(retainedAttempt.current).toBeNull();
    if (status === 409) await screen.findByText('Отслеживание остановлено');
    if (status === 403) expect(screen.queryByText(/00123456789012/)).toBeNull();
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  });
});

describe('Отслеживание Почты России', () => {
  it('проверяет номер перед отправкой и повторяет только тот же запрос с заполненной темой', async () => {
    api.saveCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<CasePostalJournal {...props} />);
    await screen.findByText('Входящее письмо');
    fireEvent.click(button('Добавить по трек-номеру'));
    const save = button('Сохранить отправление');
    for (const value of [' ', 'https://example.test/tracking#RA123456789RU', 'RA123456789RU 12345678901234']) {
      change('Трек-номер или ссылка', value);
      fireEvent.click(save);
      expect(screen.getByRole('alert').textContent).toContain('один полный трек-номер');
    }
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    change('Трек-номер или ссылка', ' 00 123456 789012 ');
    change('Тема или содержание', '  Оригиналы  ');
    act(() => { save.click(); save.click(); });
    expect((await screen.findByRole('alert')).textContent).toContain('Сохранение не подтверждено');
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    fireEvent.click(save);
    await screen.findByText('Отправление сохранено.');
    const [first, retry] = api.saveCaseJournal.mock.calls;
    expect(first[2]).toMatchObject({
      trackingNumber: tracked.trackingNumber, subject: 'Оригиналы', status: 'tracking', operationId: expect.any(String),
    });
    expect(retry[2]).toEqual(first[2]);
  });

  it.each([
    ['tracking', 'Ожидает обновления'], ['accepted', 'Принято Почтой России'], ['transit', 'В пути'],
    ['ready', 'Ожидает получения'], ['failedAttempt', 'Неудачная попытка вручения'],
    ['returning', 'Возвращается отправителю'], ['delivered', 'Доставлено'], ['returned', 'Возвращено отправителю'],
  ] as const)('при уточнении темы сохраняет статус %s и время события', async (status, label) => {
    await editTracked({ ...tracked, status });
    expect(screen.getByLabelText('Трек-номер')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Статус')).toHaveProperty('readOnly', true);
    expect(screen.getByLabelText('Статус')).toHaveProperty('value', label);
    expect(screen.getByLabelText('Дата и время события')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Комментарий')).toHaveProperty('value', '');
    expect(!!screen.queryByText(/Отслеживание завершено/)).toBe(status === 'delivered' || status === 'returned');
    change('Тема или содержание', ' Претензия ');
    fireEvent.click(button('Сохранить сведения'));
    await screen.findByText('Сведения сохранены.');
    expect(api.saveCaseJournal.mock.calls[0][2]).toMatchObject({
      status, occurredAt: tracked.occurredAt, entryId: tracked.entryId, expectedVersion: 3,
      direction: 'unspecified', itemType: 'unspecified', correspondent: '', subject: 'Претензия', note: null,
    });
  });

  it('позволяет уточнить сведения и перейти в ручной режим с обязательным подтверждением получения', async () => {
    await editTracked({ ...tracked, status: 'delivered' });
    const mode = screen.getByRole('checkbox', { name: 'Использовать статус Почты России' });
    fireEvent.click(mode);
    const save = button('Сохранить событие');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('Выберите направление и вид');
    select('Направление', 'Входящее');
    select('Вид отправления', 'Бандероль');
    change('Отправитель', ' Суд ');
    change('Тема или содержание', ' Ответ ');
    fireEvent.click(mode);
    expect(screen.getByLabelText('Статус')).toHaveProperty('value', 'Доставлено');
    fireEvent.click(mode);
    select('Статус', 'Получено');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('чем подтверждено получение');
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    change('Подтверждение получения', ' Расписка ');
    fireEvent.click(save);
    await screen.findByText('Событие сохранено.');
    expect(api.saveCaseJournal.mock.calls[0][2]).toMatchObject({
      entryId: tracked.entryId, status: 'received', direction: 'incoming', itemType: 'packet', correspondent: 'Суд',
      subject: 'Ответ', note: 'Расписка', trackingNumber: tracked.trackingNumber,
    });
  });

  it('включает автоматическое обновление ручной записи только после указания номера', async () => {
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Исходящая бандероль/ }));
    fireEvent.click(button('Изменить статус'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Использовать статус Почты России' }));
    expect(screen.getByText(/передаст трек-номер Почте России/)).toBeTruthy();
    fireEvent.click(button('Сохранить событие'));
    expect(screen.getByRole('alert').textContent).toContain('полный трек-номер');
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    change('Трек-номер', 'https://pochta.ru/tracking?barcode=ra123456789ru');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText('Событие сохранено.');
    expect(api.saveCaseJournal.mock.calls[0][2]).toMatchObject({
      entryId: packet.entryId, expectedVersion: packet.version, direction: 'outgoing', itemType: 'packet',
      trackingNumber: 'RA123456789RU', status: 'tracking', subject: packet.subject, correspondent: packet.correspondent,
    });
  });

  it('сохраняет фильтры и историю статусов у читателя без права менять записи', async () => {
    api.getCaseJournal.mockImplementation(async (_caseId, _kind, query: CaseJournalQuery) =>
      page(query.entryId ? [tracked, { ...tracked, id: 81, version: 1, status: 'tracking', note: null }] : [tracked]));
    render(<CasePostalJournal {...props} canEdit={false} />);
    const shipment = await screen.findByRole('button', { name: /00123456789012/ });
    expect(shipment.textContent).not.toMatch(/Входящее|Исходящее|Кому|От кого|Тема|Содержание/);
    expect(screen.getByText(/не подтверждает юридическое вручение/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить/ })).toBeNull();
    select('Фильтр по направлению', 'Без направления');
    await screen.findByText('В пути');
    select('Фильтр по статусу', 'В пути');
    fireEvent.click(await screen.findByRole('button', { name: /00123456789012/ }));
    expect(screen.queryByRole('button', { name: /Изменить/ })).toBeNull();
    fireEvent.click(button('История отправления'));
    await screen.findByText('Ожидает обновления');
    expect(screen.getByText('Прибыло в сортировочный центр')).toBeTruthy();
    expect(screen.queryByText(/Записано вручную/)).toBeNull();
    fireEvent.click(button('К журналу'));
    await screen.findByRole('button', { name: /00123456789012/ });
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2]).toMatchObject({ status: 'transit', direction: 'unspecified' });
  });

  it('не принимает данные с отсутствующим номером или неизвестным направлением в ручной записи', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page([{ ...tracked, trackingNumber: null }]))
      .mockResolvedValueOnce(page([{ ...letter, direction: 'unspecified' }]));
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    await screen.findByRole('alert');
    expect(button('Добавить по трек-номеру')).toHaveProperty('disabled', true);
  });
});

describe('Журнал Почта РФ', () => {
  it('показывает ручные события в часовом поясе дела и доступное вложение без кнопок записи для читателя', async () => {
    render(<CasePostalJournal {...props} canEdit={false} />);
    expect(screen.getByRole('link', { name: /Отследить отправление/ }).getAttribute('href')).toBe('https://www.pochta.ru/tracking');
    expect(await screen.findByText('Входящее письмо')).toBeTruthy();
    expect(api.getCaseJournal).toHaveBeenCalledExactlyOnceWith(15, 'postal',
      expect.objectContaining({ page: 1, pageSize: 20, order: 'desc' }), expect.any(AbortSignal));
    expect(screen.getByText(/05\.09\.2026.*14:22/)).toBeTruthy();
    expect(screen.getByText(/09\.09\.2026.*06:15/)).toBeTruthy();
    expect(button(/Входящее письмо/).textContent).toContain('От кого: АО «ТБанк»');
    expect(button(/Исходящая бандероль/).textContent).toContain('Кому: Арбитражный суд');
    expect(screen.getByText('Трек-номер: RA123456789RU')).toBeTruthy();
    expect(screen.getByText('Содержание: Заявление и документы')).toBeTruthy();
    expect(screen.queryByText('Получено под подпись')).toBeNull();
    fireEvent.click(button(/Входящее письмо/));
    expect(screen.getByText('Получено под подпись')).toBeTruthy();
    expect(screen.getByText(/Алексей С\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Добавить отправление|Изменить статус/ })).toBeNull();
    expect(api.getCaseDocumentRegistry).not.toHaveBeenCalled();
    api.downloadCaseDocument.mockRejectedValueOnce(new Error('HTTP 403'));
    fireEvent.click(button('Скачать Ответ.pdf'));
    await screen.findByText(/Документ недоступен/);
    expect(api.downloadCaseDocument).toHaveBeenCalledExactlyOnceWith(15, 90, { signal: expect.any(AbortSignal) });
  });

  it('сохраняет пустые скрытые цели раскрытия двух отправлений без дополнительных запросов', async () => {
    render(<CasePostalJournal {...props} canEdit={false} />);
    const letterButton = await screen.findByRole('button', { name: /Входящее письмо/ });
    const packetButton = screen.getByRole('button', { name: /Исходящая бандероль/ });
    const letterId = letterButton.getAttribute('aria-controls');
    const packetId = packetButton.getAttribute('aria-controls');
    expect(letterId).toBeTruthy();
    expect(packetId).toBeTruthy();
    expect(letterId).not.toBe(packetId);
    const letterTarget = document.getElementById(letterId!);
    const packetTarget = document.getElementById(packetId!);
    expect(letterTarget).not.toBeNull();
    expect(packetTarget).not.toBeNull();

    const assertCollapsed = (control: HTMLElement, target: HTMLElement) => {
      expect(control.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(control.getAttribute('aria-controls')!)).toBe(target);
      expect(target.hidden).toBe(true);
      expect(target.childNodes.length).toBe(0);
      expect(target.textContent).toBe('');
    };
    const assertExpanded = (control: HTMLElement, target: HTMLElement) => {
      expect(control.getAttribute('aria-expanded')).toBe('true');
      expect(document.getElementById(control.getAttribute('aria-controls')!)).toBe(target);
      expect(target.hidden).toBe(false);
      expect(within(target).getByRole('button', { name: 'История отправления' })).toBeTruthy();
      expect(within(target).queryByRole('button', { name: /Изменить/ })).toBeNull();
    };
    assertCollapsed(letterButton, letterTarget!);
    assertCollapsed(packetButton, packetTarget!);
    letterButton.focus();
    fireEvent.click(letterButton);
    expect(document.activeElement).toBe(letterButton);
    assertExpanded(letterButton, letterTarget!);
    assertCollapsed(packetButton, packetTarget!);
    expect(within(letterTarget!).getByText('Получено под подпись')).toBeTruthy();
    expect(within(letterTarget!).getByRole('button', { name: 'Скачать Ответ.pdf' })).toBeTruthy();
    packetButton.focus();
    fireEvent.click(packetButton);
    expect(document.activeElement).toBe(packetButton);
    assertExpanded(letterButton, letterTarget!);
    assertExpanded(packetButton, packetTarget!);
    fireEvent.click(letterButton);
    assertCollapsed(letterButton, letterTarget!);
    assertExpanded(packetButton, packetTarget!);
    expect(screen.queryByRole('button', { name: 'Скачать Ответ.pdf', hidden: true })).toBeNull();
    fireEvent.click(packetButton);
    assertCollapsed(letterButton, letterTarget!);
    assertCollapsed(packetButton, packetTarget!);
    expect(api.getCaseJournal).toHaveBeenCalledExactlyOnceWith(15, 'postal',
      expect.objectContaining({ page: 1, pageSize: 20, order: 'desc' }), expect.any(AbortSignal));
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    expect(api.downloadCaseDocument).not.toHaveBeenCalled();
    expect(api.getCaseDocumentRegistry).not.toHaveBeenCalled();
  });

  it('при чтении не объявляет журнал пустым, позволяет повторить неудачное чтение', async () => {
    api.getCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce(page([]));
    render(<CasePostalJournal {...props} />);
    expect(screen.getByRole('status').textContent).toContain('Загрузка');
    expect(screen.queryByText(/пока нет почтовых/)).toBeNull();
    expect(button('Добавить отправление')).toHaveProperty('disabled', true);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    await screen.findByText('По делу пока нет почтовых отправлений.');
    expect(api.getCaseJournal).toHaveBeenCalledTimes(2);
    expect(button('Добавить отправление')).toHaveProperty('disabled', false);
  });

  it('передаёт поиск, направление, статус и порядок на сервер и сбрасывает страницу', async () => {
    api.getCaseJournal.mockImplementation(async (_caseId, _kind, query: CaseJournalQuery) =>
      query.search ? page([]) : page([query.page === 2 ? packet : letter], query.page, 21));
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    await screen.findByText('Исходящая бандероль');
    select('Фильтр по направлению', 'Входящие');
    await screen.findByText('Входящее письмо');
    select('Фильтр по статусу', 'Получено');
    select('Сортировка по дате', 'Сначала старые');
    change('Поиск по отправлениям', '  уведомление ');
    expect(screen.queryByText('Входящее письмо')).toBeNull();
    await screen.findByText('По заданным условиям отправлений нет.');
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(15, 'postal', expect.objectContaining({
      search: 'уведомление', page: 1, direction: 'incoming', status: 'received', order: 'asc',
    }), expect.any(AbortSignal));
  });

  it('сохраняет вторую страницу при сворачивании и возврате из истории отправления', async () => {
    api.getCaseJournal.mockImplementation(async (_caseId, _kind, query: CaseJournalQuery) => {
      if (query.entryId) return page([packet]);
      return page([query.page === 2 ? packet : letter], query.page, 21);
    });
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Исходящая бандероль/ }));
    fireEvent.click(button('Свернуть раздел «Журнал Почта РФ»'));
    expect(screen.queryByRole('button', { name: 'История отправления' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить отправление' })).toBeNull();
    fireEvent.click(button('Развернуть раздел «Журнал Почта РФ»'));
    expect(api.getCaseJournal).toHaveBeenCalledTimes(2);
    fireEvent.click(button('История отправления'));
    await screen.findByText('Исходящая бандероль');
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(15, 'postal', expect.objectContaining({
      entryId: packet.entryId, page: 1,
    }), expect.any(AbortSignal));
    fireEvent.click(button('К журналу'));
    await screen.findByRole('button', { name: /Исходящая бандероль/ });
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(15, 'postal', expect.objectContaining({
      page: 2, entryId: undefined,
    }), expect.any(AbortSignal));
    fireEvent.click(button('Добавить отправление'));
    expect(screen.queryByRole('button', { name: /Свернуть раздел/ })).toBeNull();
  });

  it('по запросу читает историю одного отправления и не позволяет править старую версию', async () => {
    const prior: Row = { ...letter, id: 41, version: 1, note: 'Ожидаем письмо', status: 'registered', documentId: null };
    api.getCaseJournal.mockResolvedValueOnce(page([letter])).mockResolvedValueOnce(page([letter, prior]));
    render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Входящее письмо/ }));
    expect(api.getCaseJournal).toHaveBeenCalledOnce();
    fireEvent.click(button('История отправления'));
    await screen.findByText('Ожидаем письмо');
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(15, 'postal', expect.objectContaining({
      entryId: 41, page: 1, order: 'desc',
    }), expect.any(AbortSignal));
    expect(screen.queryByRole('button', { name: /Добавить отправление|Изменить статус/ })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(button('К журналу'));
    await screen.findByText('Исходящая бандероль');
    expect(screen.queryByText('Ожидаем письмо')).toBeNull();
    expect(api.getCaseJournal.mock.calls.at(-1)?.[2].entryId).toBeUndefined();
  });

  it('регистрирует исходящую бандероль с документом, нормализует трек и переводит местное время в UTC', async () => {
    await add();
    expect(screen.getByText('Новосибирск (UTC+7)')).toBeTruthy();
    expect(api.getCaseDocumentRegistry).not.toHaveBeenCalled();
    select('Направление', 'Исходящее');
    select('Вид отправления', 'Бандероль');
    change('Получатель', '  Арбитражный суд  ');
    change('Дата и время события', '2026-12-01T00:15');
    change('Трек-номер', ' ra 123456789 ru ');
    api.getCaseDocumentRegistry.mockResolvedValueOnce({
      page: 1, pageSize: 10, total: 1,
      items: [{ id: 75, clientCaseId: 15, originalFileName: 'Заявление.pdf', documentType: 'Заявление', version: 3 }],
    });
    fireEvent.click(button('Выбрать документ'));
    fireEvent.click(await screen.findByRole('button', { name: /Заявление\.pdf/ }));
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText('Отправление сохранено.');
    expect(api.saveCaseJournal).toHaveBeenCalledExactlyOnceWith(15, 'postal', {
      operationId: expect.any(String), direction: 'outgoing', itemType: 'packet', status: 'registered',
      occurredAt: '2026-11-30T17:15:00.000Z', trackingNumber: 'RA123456789RU',
      correspondent: 'Арбитражный суд', subject: 'Уведомление', note: null, documentId: 75,
    }, expect.any(AbortSignal));
    expect(api.getCaseJournal).toHaveBeenCalledTimes(2);
  });

  it('отклоняет пустые обязательные поля, неполный трек и неявное получение или ошибку', async () => {
    await add();
    const save = button('Сохранить отправление');
    change('Отправитель', '  ');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('Укажите отправителя');
    change('Отправитель', 'ООО «Пример»');
    change('Тема или содержание', '   ');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('Укажите тему');
    change('Тема или содержание', 'Иск');
    for (const track of ['1234567890123', 'RA12345678RU', 'РА123456789RU', 'RA1234567890RU']) {
      change('Трек-номер', track);
      fireEvent.click(save);
      expect(screen.getByRole('alert').textContent).toContain('полный трек-номер');
    }
    change('Трек-номер', '12345678901234');
    select('Статус', 'Получено');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('чем подтверждено получение');
    select('Статус', 'Ошибка');
    change('Причина ошибки', '   ');
    fireEvent.click(save);
    expect(screen.getByRole('alert').textContent).toContain('причину ошибки');
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    change('Причина ошибки', 'Адресат выбыл');
    fireEvent.click(save);
    await screen.findByText('Отправление сохранено.');
    expect(api.saveCaseJournal.mock.calls[0][2]).toMatchObject({
      trackingNumber: '12345678901234', status: 'error', note: 'Адресат выбыл',
    });
  });

  it('добавляет событие к актуальной версии, сохраняет секунды и исключает внесение задним числом', async () => {
    await editLetter();
    expect(screen.getByLabelText('Трек-номер')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Подтверждение получения')).toHaveProperty('value', '');
    expect(screen.getByText('Ответ.pdf')).toBeTruthy();
    change('Дата и время события', '2026-09-05T14:21');
    fireEvent.click(button('Сохранить событие'));
    expect(screen.getByRole('alert').textContent).toContain('раньше последнего события');
    expect(api.saveCaseJournal).not.toHaveBeenCalled();
    change('Дата и время события', '2026-09-05T14:22');
    change('Подтверждение получения', '  Уточнение по уведомлению о вручении  ');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText('Событие сохранено.');
    expect(api.saveCaseJournal).toHaveBeenCalledExactlyOnceWith(15, 'postal', expect.objectContaining({
      entryId: 41, expectedVersion: 2, trackingNumber: 'RA123456789RU', documentId: 90,
      occurredAt: '2026-09-05T07:22:15.000Z', status: 'received', note: 'Уточнение по уведомлению о вручении',
    }), expect.any(AbortSignal));
  });

  it('сохраняет ключ операции при повторе после потери ответа и не отправляет повторный запрос параллельно', async () => {
    await add();
    api.saveCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
    const save = button('Сохранить отправление');
    act(() => { save.click(); save.click(); });
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    expect((await screen.findByRole('alert')).textContent).toContain('Сохранение не подтверждено');
    fireEvent.click(save);
    await screen.findByText('Отправление сохранено.');
    const [first, retry] = api.saveCaseJournal.mock.calls;
    expect(first[2]).toMatchObject({ operationId: expect.any(String), trackingNumber: null, status: 'registered' });
    expect(retry[2]).toEqual(first[2]);
  });

  it('после разрыва во время записи повторяет исходное письмо только по команде и с прежним ключом', async () => {
    const { retainedAttempt, original } = await disconnectUntrackedLetter('pending');
    let finishRead!: (result: ReturnType<typeof page>) => void;
    api.getCaseJournal.mockReturnValueOnce(new Promise<ReturnType<typeof page>>(resolve => { finishRead = resolve; }));
    render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    expectNewLetterBlocked();
    await act(async () => finishRead(page([packet])));
    const retry = await screen.findByRole('button', { name: 'Повторить сохранение' });
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    expectNewLetterBlocked();
    let finishSave!: (result: Row) => void;
    api.saveCaseJournal.mockReturnValueOnce(new Promise<Row>(resolve => { finishSave = resolve; }));
    act(() => { retry.click(); retry.click(); });
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    expect(api.saveCaseJournal).toHaveBeenNthCalledWith(2, 15, 'postal', original, expect.any(AbortSignal));
    expectNewLetterBlocked();
    const dismiss = screen.queryByRole('button', { name: 'Сверка завершена' });
    if (dismiss) expect(dismiss).toHaveProperty('disabled', true);
    await act(async () => finishSave({ ...original, id: 122, entryId: 122, version: 1, createdAt: '2026-09-09T06:08:00Z' }));
    await waitFor(() => expect(button('Добавить отправление')).toHaveProperty('disabled', false));
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    expect(retainedAttempt.current).toBeNull();
  });

  it('после ошибки сети позволяет завершить сверку без повторного запроса и создать письмо с новым ключом', async () => {
    const { retainedAttempt, original } = await disconnectUntrackedLetter('network');
    const reconnected = render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    const dismiss = await screen.findByRole('button', { name: 'Сверка завершена' });
    expect(button('Повторить сохранение')).toBeTruthy();
    expectNewLetterBlocked();
    fireEvent.click(dismiss);
    await waitFor(() => expect(button('Добавить отправление')).toHaveProperty('disabled', false));
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    expect(retainedAttempt.current).toBeNull();
    reconnected.unmount();
    render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    await screen.findByText('Входящее письмо');
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    fillUntrackedLetter();
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText('Отправление сохранено.');
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    const next = api.saveCaseJournal.mock.calls[1][2];
    expect(next).toEqual({ ...original, operationId: expect.any(String) });
    expect(next.operationId).not.toBe(original.operationId);
  });

  it('не показывает данные и действия незавершённой попытки при отказе в чтении после переподключения', async () => {
    const { retainedAttempt } = await disconnectUntrackedLetter('network');
    api.getCaseJournal.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    render(<CasePostalJournal {...props} retainedAttempt={retainedAttempt} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(screen.queryByRole('button', { name: /Повторить сохранение|Сверка завершена/ })).toBeNull();
    expect(screen.queryByText(/Заявление без трек-номера/)).toBeNull();
    expectNewLetterBlocked();
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  });

  it('сохраняет часовой пояс открытой формы до записи, даже если позже пришли настройки профиля', async () => {
    const view = render(<CasePostalJournal {...props} />);
    await screen.findByText('Входящее письмо');
    fireEvent.click(button('Добавить отправление'));
    change('Отправитель', 'Организация');
    change('Тема или содержание', 'Претензия');
    change('Дата и время события', '2026-09-07T12:00');
    view.rerender(<CasePostalJournal {...props} timeZoneId="Europe/Moscow" />);
    expect(screen.getByText('Новосибирск (UTC+7)')).toBeTruthy();
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText('Отправление сохранено.');
    expect(api.saveCaseJournal.mock.calls[0][2].occurredAt).toBe('2026-09-07T05:00:00.000Z');
    await screen.findByText(/05\.09\.2026.*10:22/);
  });

  it('VIS-09: после конфликта сохраняет черновик и допускает повтор записи только после сверки версии', async () => {
    await editLetter();
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Требуется сверка.'));
    let failRead!: (error: Error) => void;
    api.getCaseJournal.mockReturnValueOnce(new Promise<never>((_, reject) => { failRead = reject; }));
    change('Подтверждение получения', 'Подпись');
    fireEvent.click(button('Сохранить событие'));

    const expectBlocked = () => {
      expect(button('Сохранить событие')).toHaveProperty('disabled', true);
      fireEvent.submit(screen.getByRole('form', { name: 'Новое событие отправления' }));
      expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    };
    await screen.findByText('Проверяем текущую версию отправления…');
    change('Подтверждение получения', 'Подпись на квитанции');
    expectBlocked();
    await act(async () => { failRead(new Error('HTTP 500 - private failure')); });
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось сверить версию отправления');
    expect(screen.queryByText(/private failure/)).toBeNull();
    expectBlocked();

    fireEvent.click(button('Повторить проверку'));
    await waitFor(() => expect(button('Сохранить событие')).toHaveProperty('disabled', false));
    expect(api.getCaseJournal).toHaveBeenCalledTimes(3);
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('Подтверждение получения')).toHaveProperty('value', 'Подпись на квитанции');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText('Событие сохранено.');
    expect(api.saveCaseJournal).toHaveBeenCalledTimes(2);
    expect(api.saveCaseJournal.mock.calls[1][2]).toMatchObject({
      entryId: letter.entryId, expectedVersion: letter.version, note: 'Подпись на квитанции',
      operationId: api.saveCaseJournal.mock.calls[0][2].operationId,
    });
  });

  it.each(['смена версии', 'замена события', 'отзыв доступа'])('VIS-09: повтор сверки не разрешает старую правку при исходе «%s»', async outcome => {
    await editTracked();
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Требуется сверка.'));
    api.getCaseJournal.mockRejectedValueOnce(new Error('Failed to fetch'));
    change('Тема или содержание', 'Черновик темы');
    fireEvent.click(button('Сохранить сведения'));
    const retry = await screen.findByRole('button', { name: 'Повторить проверку' });
    expect(button('Сохранить сведения')).toHaveProperty('disabled', true);
    if (outcome === 'отзыв доступа') api.getCaseJournal.mockRejectedValueOnce(new Error('HTTP 403'));
    else if (outcome === 'замена события') api.getCaseJournal.mockResolvedValueOnce(page([{ ...tracked, id: 85 }]));
    else api.getCaseJournal.mockResolvedValueOnce(page([{ ...tracked, id: 85, version: 4 }]));
    fireEvent.click(retry);
    if (outcome === 'отзыв доступа') {
      await screen.findByText(/Нет доступа к записям этого дела/);
      expect(screen.queryByLabelText('Тема или содержание')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Сохранить сведения' })).toBeNull();
    } else {
      await screen.findByText(/Запись уже изменилась/);
      expect(screen.getByLabelText('Тема или содержание')).toHaveProperty('value', 'Черновик темы');
      expect(button('Сохранить сведения')).toHaveProperty('disabled', true);
      fireEvent.submit(screen.getByRole('form', { name: 'Изменить сведения об отправлении' }));
    }
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  });

  it('не записывает старую версию поверх параллельного изменения', async () => {
    await editLetter();
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Отправление уже изменено.'));
    api.getCaseJournal.mockResolvedValueOnce(page([{ ...letter, id: 91, version: 3, subject: 'Новая редакция' }]));
    change('Подтверждение получения', 'Квитанция');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText(/Запись уже изменилась/);
    expect(screen.getByLabelText('Подтверждение получения')).toHaveProperty('value', 'Квитанция');
    expect(button('Сохранить событие')).toHaveProperty('disabled', true);
    fireEvent.click(button('Отмена'));
    expect(screen.getByText('Тема: Новая редакция')).toBeTruthy();
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
  });

  it('не повторяет запись после конфликта, если новый статус вывел отправление из фильтра', async () => {
    api.getCaseJournal.mockResolvedValueOnce(page([letter]));
    render(<CasePostalJournal {...props} />);
    await screen.findByText('Входящее письмо');
    api.getCaseJournal.mockResolvedValueOnce(page([packet]));
    select('Фильтр по статусу', 'Отправлено');
    fireEvent.click(await screen.findByRole('button', { name: /Исходящая бандероль/ }));
    fireEvent.click(button('Изменить статус'));
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 409 - Отправление уже изменено.'));
    api.getCaseJournal.mockResolvedValueOnce(page([]));
    change('Комментарий', 'Уточнение по квитанции');
    fireEvent.click(button('Сохранить событие'));
    await screen.findByText(/Запись уже изменилась/);
    expect(api.getCaseJournal).toHaveBeenLastCalledWith(15, 'postal', expect.objectContaining({ status: 'sent' }), expect.any(AbortSignal));
    expect(screen.getByLabelText('Комментарий')).toHaveProperty('value', 'Уточнение по квитанции');
    change('Комментарий', 'Дополнение');
    expect(button('Сохранить событие')).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('form', { name: 'Новое событие отправления' }));
    expect(api.saveCaseJournal).toHaveBeenCalledOnce();
    fireEvent.click(button('Отмена'));
    expect(screen.getByText('По заданным условиям отправлений нет.')).toBeTruthy();
  });

  it('очищает карточку после отказа в доступе к записи и не возвращает данные повторным чтением', async () => {
    await editLetter();
    api.saveCaseJournal.mockRejectedValueOnce(new Error('HTTP 403'));
    change('Подтверждение получения', 'Подпись');
    fireEvent.click(button('Сохранить событие'));
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(screen.queryByLabelText('Подтверждение получения')).toBeNull();
    expect(screen.queryByText('Входящее письмо')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить отправление' })).toBeNull();
  });

  it('не переносит черновик или ответ от прежнего дела при переключении', async () => {
    let resolve!: (row: Row) => void;
    api.saveCaseJournal.mockReturnValueOnce(new Promise<Row>(yes => { resolve = yes; }));
    const view = render(<CasePostalJournal {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Входящее письмо/ }));
    fireEvent.click(button('Изменить статус'));
    change('Подтверждение получения', 'Данные прежнего дела');
    fireEvent.click(button('Сохранить событие'));
    api.getCaseJournal.mockResolvedValueOnce(page([]));
    view.rerender(<CasePostalJournal {...props} caseId={73} />);
    await screen.findByText('По делу пока нет почтовых отправлений.');
    expect(api.saveCaseJournal.mock.calls[0][3].aborted).toBe(true);
    await act(async () => resolve({ ...letter, id: 101, version: 3 }));
    expect(screen.queryByText('Событие сохранено.')).toBeNull();
    expect(screen.queryByLabelText('Подтверждение получения')).toBeNull();
    expect(api.getCaseJournal).toHaveBeenCalledTimes(2);
  });
});
