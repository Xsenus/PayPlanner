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
});
