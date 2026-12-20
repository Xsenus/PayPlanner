import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { CasePostalJournal } from './CasePostalJournal';

const request = vi.fn<typeof fetch>();
const page = (trackingAvailable: boolean, items: unknown[] = []) =>
  Response.json({ trackingAvailable, items, total: items.length, page: 1, pageSize: 20, allEvents: false });
const button = (name: string) => screen.getByRole('button', { name });
const saved = {
  entryId: 81, id: 81, version: 1, createdAt: '2026-09-06T08:23:43Z', occurredAt: '2026-09-06T08:23:00Z',
  direction: 'unspecified', itemType: 'unspecified', correspondent: '', subject: '',
  trackingNumber: 'RA123456789RU', status: 'tracking',
};

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => {
  session = documentCopyTestSession();
  vi.stubGlobal('fetch', request.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  session.restore();
});

async function enterLink() {
  render(<CasePostalJournal caseId={15} timeZoneId="Asia/Novosibirsk" canEdit />);
  await screen.findByText('По делу пока нет почтовых отправлений.');
  fireEvent.click(button('Добавить по трек-номеру'));
  expect(screen.getAllByRole('textbox')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Трек-номер или ссылка'), {
    target: { value: 'https://www.pochta.ru/tracking#ra123456789ru' },
  });
  expect(request).toHaveBeenCalledOnce();
}

describe('Почтовый журнал и API', () => {
  it('останавливает и возобновляет опрос только по трек-номеру даже без подключения, не меняя событие', async () => {
    const paused = { ...saved, id: 82, version: 2, trackingPaused: true };
    const resumed = { ...saved, id: 83, version: 3, trackingPaused: false };
    request.mockResolvedValueOnce(page(false, [saved]))
      .mockResolvedValueOnce(Response.json(paused)).mockResolvedValueOnce(page(false, [paused]))
      .mockResolvedValueOnce(Response.json(resumed)).mockResolvedValueOnce(page(false, [resumed]));
    render(<CasePostalJournal caseId={15} timeZoneId="Asia/Novosibirsk" canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Не отслеживать' }));
    await screen.findByText('Отслеживание остановлено');
    expect(screen.getByRole('button', { name: /RA123456789RU/ }).textContent).toContain('Ожидает обновления');
    expect(screen.getByText(/Автоматическая проверка не подключена на сервере/)).toBeTruthy();
    fireEvent.click(button('Возобновить отслеживание'));
    await screen.findByRole('button', { name: 'Не отслеживать' });
    expect(screen.queryByText('Отслеживание остановлено')).toBeNull();
    const posts = request.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(2);
    const [pause, resume] = posts.map(([target, command]) => {
      expect(String(target)).toMatch(/\/v2\/cases\/15\/journals\/postal$/);
      return JSON.parse(String(command?.body));
    });
    const unchanged = {
      entryId: 81, occurredAt: saved.occurredAt, documentId: null, note: null, status: 'tracking',
      direction: 'unspecified', itemType: 'unspecified', correspondent: '', subject: '', trackingNumber: saved.trackingNumber,
    };
    expect(pause).toEqual({ ...unchanged, operationId: expect.any(String), expectedVersion: 1, trackingPaused: true });
    expect(resume).toEqual({ ...unchanged, operationId: expect.any(String), expectedVersion: 2, trackingPaused: false });
    expect(resume.operationId).not.toBe(pause.operationId);
  });

  it('в обычной правке сведений опускает trackingPaused и оставляет паузу у текущей записи и в истории', async () => {
    const paused = { ...saved, status: 'ready', trackingPaused: true, version: 2, id: 82 };
    const updated = { ...paused, id: 83, version: 3, subject: 'Опись' };
    request.mockResolvedValueOnce(page(true, [paused]))
      .mockResolvedValueOnce(Response.json(updated)).mockResolvedValueOnce(page(true, [updated]))
      .mockResolvedValueOnce(page(true, [updated, paused, saved]));
    render(<CasePostalJournal caseId={15} timeZoneId="Asia/Novosibirsk" canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: /RA123456789RU/ }));
    fireEvent.click(button('Изменить сведения'));
    expect(screen.getByText(/При сохранении сведений оно останется на паузе/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Тема или содержание'), { target: { value: updated.subject } });
    fireEvent.click(button('Сохранить сведения'));
    await screen.findByText('Тема: Опись');
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty('trackingPaused');
    fireEvent.click(screen.getByRole('button', { name: /RA123456789RU/ }));
    fireEvent.click(button('История отправления'));
    await screen.findByText('Ожидает обновления');
    expect(screen.getAllByText('Отслеживание остановлено')).toHaveLength(2);
    expect(screen.getAllByText('Ожидает получения')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Не отслеживать|Возобновить отслеживание|Изменить/ })).toBeNull();
  });

  it('при отключённом опросе предупреждает до и после записи и передаёт в API только номер без ссылки', async () => {
    request.mockResolvedValueOnce(page(false))
      .mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(page(false, [saved]))
      .mockResolvedValueOnce(page(true, [{ ...saved, id: 82, version: 2, status: 'accepted' }]));
    await enterLink();
    expect(screen.getByText(/Автоматическая проверка не подключена на сервере/)).toBeTruthy();
    expect(screen.getByText(/передаст трек-номер Почте России после подключения/)).toBeTruthy();
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText('Ожидает обновления');
    expect(screen.getByText('Отправление сохранено.')).toBeTruthy();
    expect(screen.getByText(/Записи сохраняются в журнале/)).toBeTruthy();
    expect(screen.getByText('Трек-номер: RA123456789RU')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(3);
    const [target, command] = request.mock.calls[1];
    expect(String(target)).toMatch(/\/v2\/cases\/15\/journals\/postal$/);
    expect(command).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(command?.body))).toEqual({
      operationId: expect.any(String), occurredAt: expect.stringMatching(/Z$/), documentId: null, note: null,
      direction: 'unspecified', itemType: 'unspecified', correspondent: '', subject: '',
      status: 'tracking', trackingNumber: 'RA123456789RU',
    });
    fireEvent.click(button('Обновить почтовый журнал'));
    await screen.findByText('Принято Почтой России');
    expect(screen.queryByText(/Автоматическая проверка не подключена на сервере/)).toBeNull();
  });

  it('не подтверждает сохранение при несовпадении номера и не создаёт дубль при конфликте', async () => {
    request.mockResolvedValueOnce(page(true))
      .mockResolvedValueOnce(Response.json({ ...saved, trackingNumber: '00123456789012' }))
      .mockResolvedValueOnce(Response.json({ message: 'Трек-номер уже зарегистрирован.' }, { status: 409 }))
      .mockResolvedValueOnce(page(true, [saved]));
    await enterLink();
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText(/Сохранение не подтверждено/);
    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText(/Трек-номер уже зарегистрирован/);
    expect(screen.queryByText('Отправление сохранено.')).toBeNull();
    expect(request.mock.calls[2][1]?.body).toBe(request.mock.calls[1][1]?.body);
    fireEvent.click(button('Отмена'));
    await screen.findByText('Трек-номер: RA123456789RU');
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('подтверждает номер из чека только в черновике, не передавая текст чека или тему провайдеру', async () => {
    const result = { ...saved, trackingNumber: '00123456789012', subject: 'Тема остаётся' };
    request.mockResolvedValueOnce(page(false))
      .mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(page(false, [result]));
    await enterLink();
    const number = screen.getByLabelText('Трек-номер или ссылка');
    const original = (number as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText('Тема или содержание'), { target: { value: 'Тема остаётся' } });
    fireEvent.click(button('Вставить строку из чека'));
    fireEvent.change(screen.getByLabelText('Строка из чека'), {
      target: { value: 'РПО: 00 123456 789012\r\nФД: 12345678901234' },
    });
    await screen.findByText('Найден трек-номер: 00123456789012');
    expect(number).toHaveProperty('value', original);
    expect(button('Сохранить отправление')).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('form', { name: 'Добавить по трек-номеру' }));
    expect(request).toHaveBeenCalledOnce();

    fireEvent.click(button('Подставить в черновик'));
    expect(number).toHaveProperty('value', '00123456789012');
    expect(document.activeElement).toBe(number);
    expect(screen.getByLabelText('Тема или содержание')).toHaveProperty('value', 'Тема остаётся');
    expect(screen.queryByLabelText('Строка из чека')).toBeNull();
    expect(request).toHaveBeenCalledOnce();

    fireEvent.click(button('Сохранить отправление'));
    await screen.findByText('Отправление сохранено.');
    const posts = request.mock.calls.filter(([, opts]) => opts?.method === 'POST');
    expect(posts).toHaveLength(1);
    const [target, opts] = posts[0];
    expect(String(target)).toMatch(/\/v2\/cases\/15\/journals\/postal$/);
    expect(String(opts?.body)).not.toContain('12345678901234');
    expect(JSON.parse(String(opts?.body))).toMatchObject({
      trackingNumber: '00123456789012', subject: 'Тема остаётся', documentId: null, status: 'tracking',
    });
  });

  it('не склеивает номер из двух строк и подставляет одиночный номер с пустым обрамлением', async () => {
    request.mockResolvedValueOnce(page(false));
    await enterLink();
    const number = screen.getByLabelText('Трек-номер или ссылка');
    const original = (number as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText('Тема или содержание'), { target: { value: 'Тема остаётся' } });
    fireEvent.click(button('Вставить строку из чека'));
    const receipt = screen.getByLabelText('Строка из чека');
    for (const separator of ['\u2028', '\u2029']) {
      fireEvent.change(receipt, { target: { value: '0012345' + separator + '6789012' } });
      await screen.findByText(/Не удалось однозначно найти трек-номер/);
      expect(button('Подставить в черновик')).toHaveProperty('disabled', true);
      expect(number).toHaveProperty('value', original);
      expect(request).toHaveBeenCalledOnce();
    }
    fireEvent.change(receipt, { target: { value: '00123456789012\n' } });
    await screen.findByText('Найден трек-номер: 00123456789012');
    fireEvent.submit(screen.getByRole('form', { name: 'Добавить по трек-номеру' }));
    expect(request).toHaveBeenCalledOnce();
    fireEvent.click(button('Подставить в черновик'));
    expect(number).toHaveProperty('value', '00123456789012');
    expect(screen.getByLabelText('Тема или содержание')).toHaveProperty('value', 'Тема остаётся');
    expect(screen.queryByLabelText('Строка из чека')).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });

  it('не заменяет ручной номер при неоднозначном чеке и очищает текст после закрытия', async () => {
    request.mockResolvedValueOnce(page(false));
    await enterLink();
    const number = screen.getByLabelText('Трек-номер или ссылка');
    const original = (number as HTMLInputElement).value;
    fireEvent.click(button('Вставить строку из чека'));
    fireEvent.change(screen.getByLabelText('Строка из чека'), {
      target: { value: 'РПО: 00123456789012\nТрек-номер: RA123456789RU' },
    });
    await screen.findByText(/Найдено несколько трек-номеров/);
    expect(button('Подставить в черновик')).toHaveProperty('disabled', true);
    fireEvent.click(button('Закрыть ввод из чека'));
    expect(number).toHaveProperty('value', original);
    fireEvent.click(button('Вставить строку из чека'));
    expect(screen.getByLabelText('Строка из чека')).toHaveProperty('value', '');
    expect(request).toHaveBeenCalledOnce();
  });

  it('не переносит введённую строку в другое дело и не предлагает ввод пользователю без права', async () => {
    request.mockResolvedValueOnce(page(false)).mockResolvedValueOnce(page(false)).mockResolvedValueOnce(page(false));
    const timeZoneId = 'Asia/Novosibirsk';
    const view = render(<CasePostalJournal caseId={15} timeZoneId={timeZoneId} canEdit />);
    await screen.findByText('По делу пока нет почтовых отправлений.');
    fireEvent.click(button('Добавить по трек-номеру'));
    fireEvent.click(button('Вставить строку из чека'));
    fireEvent.change(screen.getByLabelText('Строка из чека'), { target: { value: 'РПО: 00123456789012' } });
    view.rerender(<CasePostalJournal caseId={16} timeZoneId={timeZoneId} canEdit />);
    await screen.findByText('По делу пока нет почтовых отправлений.');
    fireEvent.click(button('Добавить по трек-номеру'));
    fireEvent.click(button('Вставить строку из чека'));
    expect(screen.getByLabelText('Строка из чека')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Трек-номер или ссылка')).toHaveProperty('value', '');
    view.rerender(<CasePostalJournal caseId={16} timeZoneId={timeZoneId} canEdit={false} />);
    await screen.findByText('По делу пока нет почтовых отправлений.');
    expect(screen.queryByRole('button', { name: 'Добавить по трек-номеру' })).toBeNull();
    expect(request.mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false);
  });

});
