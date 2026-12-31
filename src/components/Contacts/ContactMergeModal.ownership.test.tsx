import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactMergeModal } from './ContactMergeModal';
import { apiService, type ContactDirectoryItemDto, type ContactMergePreviewDto } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';

const confirm = vi.hoisted(() => vi.fn());
const success = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ success, error: vi.fn() }) }));
vi.mock('../../services/api', () => ({ apiService: { getContacts: vi.fn(), previewContactMerge: vi.fn(), mergeContacts: vi.fn() } }));

function contact(sourceId: number): ContactDirectoryItemDto {
  return { sourceId, sourceType: 'external', category: 'people', contactType: 'Person', roles: ['Contact'], fullName: `Контакт ${sourceId}`, phones: ['+70000000000'], emails: [], hasFullProfile: false, isActive: true, syncToPhonebook: false };
}
const preview: ContactMergePreviewDto = { canMerge: true, conflicts: [], affectedLinks: 3, primaryName: 'Контакт 1', duplicateName: 'Контакт 2', phones: [], emails: [] };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function props() { return { ownerScope: 'all', onMerged: vi.fn(), onClose: vi.fn() }; }
async function selectPair(duplicate = 2) {
  await screen.findAllByRole('option', { name: /Контакт 1/ });
  fireEvent.change(screen.getByRole('combobox', { name: 'Основная карточка' }), { target: { value: 'external:1' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Дубль в архив' }), { target: { value: `external:${duplicate}` } });
}

describe('Contact merge operation owner', () => {
  beforeEach(() => {
    vi.resetAllMocks(); localStorage.clear();
    vi.mocked(apiService.getContacts).mockResolvedValue([contact(1), contact(2), contact(3)]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue(preview);
    vi.mocked(apiService.mergeContacts).mockResolvedValue(preview);
    confirm.mockResolvedValue(true);
  });

  it('announces the confirmed duplicate group count, without selecting or merging contacts', async () => {
    const pending = deferred<ContactDirectoryItemDto[]>();
    vi.mocked(apiService.getContacts).mockReturnValueOnce(pending.promise);
    render(<ContactMergeModal {...props()} />);
    const status = screen.getByRole('status', { name: 'Результат поиска дублей' });
    expect(status.textContent).toBe('');
    expect(screen.getByText('Ищем возможные дубли…')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /Возможные совпадения/ })).toBeNull();
    await act(async () => pending.resolve([
      { ...contact(1), emails: ['cnt01-pair@contacts.test'] },
      { ...contact(2), emails: ['cnt01-pair@contacts.test'] },
    ]));
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' })).toBe(status);
    expect(status.textContent).toBe('Групп возможных совпадений: 1.');
    expect(screen.getByRole('heading', { name: 'Возможные совпадения: 1' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Основная карточка' })).toHaveProperty('value', '');
    expect(screen.getByRole('combobox', { name: 'Дубль в архив' })).toHaveProperty('value', '');
    expect(apiService.getContacts).toHaveBeenCalledTimes(1);
    expect(apiService.getContacts).toHaveBeenCalledWith(
      { scope: 'all', includeLinkedProfiles: true, mergeCandidates: true },
      { signal: expect.any(AbortSignal) },
    );
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('stops the current directory read, ignores a late result and runs a new search in place', async () => {
    const old = deferred<ContactDirectoryItemDto[]>();
    const next = deferred<ContactDirectoryItemDto[]>();
    const getContacts = vi.mocked(apiService.getContacts);
    getContacts.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const p = props();
    render(<ContactMergeModal {...p} />);
    const status = screen.getByRole('status', { name: 'Результат поиска дублей' });
    fireEvent.click(screen.getByRole('button', { name: 'Остановить загрузку' }));
    expect(getContacts.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.getByText('Поиск остановлен.')).toBeTruthy();
    expect(status.textContent).toBe('');
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Запустить поиск' }));
    expect(getContacts).toHaveBeenCalledTimes(2);
    await act(async () => old.resolve([contact(1)]));
    expect(screen.getByText('Ищем возможные дубли…')).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Контакт 1/ })).toBeNull();
    expect(status.textContent).toBe('');
    await act(async () => next.resolve([contact(2)]));
    expect(status.textContent).toBe('Групп возможных совпадений: 0.');
    expect(screen.getAllByRole('option', { name: /Контакт 2/ })).toHaveLength(2);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('refresh invalidates a pending preview, clears the selected pair and leaves no stale contacts on failure', async () => {
    const pending = deferred<ContactMergePreviewDto>();
    const read = deferred<ContactDirectoryItemDto[]>();
    vi.mocked(apiService.previewContactMerge).mockReturnValueOnce(pending.promise);
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Проверяем связи и права…');
    const signal = vi.mocked(apiService.previewContactMerge).mock.calls[0][1]?.signal;
    vi.mocked(apiService.getContacts).mockReturnValueOnce(read.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить поиск' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' }).textContent).toBe('');
    expect(screen.queryByRole('option', { name: /Контакт 1/ })).toBeNull();
    await act(async () => pending.resolve(preview));
    expect(screen.queryByText(/Будет перенесено связей/)).toBeNull();
    await act(async () => read.reject(new Error('Каталог недоступен')));
    expect(screen.getByText('Каталог недоступен')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить контакты повторно' }));
    await screen.findAllByRole('option', { name: /Контакт 1/ });
    expect(screen.getByRole('combobox', { name: 'Основная карточка' })).toHaveProperty('value', '');
    expect(screen.getByRole('combobox', { name: 'Дубль в архив' })).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Объединить и архивировать' })).toHaveProperty('disabled', true);
    expect(apiService.previewContactMerge).toHaveBeenCalledTimes(1);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('blocks refresh, criteria changes and dismissals while a merge confirmation is open', async () => {
    const approval = deferred<boolean>();
    confirm.mockReturnValueOnce(approval.promise);
    const emails = ['family@example.org'];
    vi.mocked(apiService.getContacts).mockResolvedValue([{ ...contact(1), emails }, { ...contact(2), emails }]);
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    const refresh = screen.getByRole('button', { name: 'Обновить поиск' });
    const email = screen.getByRole('checkbox', { name: 'Email' });
    const hide = screen.getByRole('button', { name: /Скрыть пару/ });
    for (const control of [refresh, email, hide]) expect(control).toHaveProperty('disabled', true);
    await act(async () => approval.resolve(false));
    expect(refresh).toHaveProperty('disabled', false);
    expect(apiService.getContacts).toHaveBeenCalledTimes(1);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('swaps the actual pair, cancels the old preview and rechecks the reverse direction', async () => {
    const old = deferred<ContactMergePreviewDto>();
    const previewRequest = vi.mocked(apiService.previewContactMerge);
    previewRequest.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
      ...preview, primaryName: 'Контакт 2', duplicateName: 'Контакт 1', canMerge: false, conflicts: ['Конфликт при смене основной карточки'],
    });
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Проверяем связи и права…');
    fireEvent.click(screen.getByRole('button', { name: 'Поменять карточки местами' }));
    await screen.findByText('Конфликт при смене основной карточки');
    expect(previewRequest.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(previewRequest).toHaveBeenLastCalledWith({
      primarySourceType: 'external', primarySourceId: 2, duplicateSourceType: 'external', duplicateSourceId: 1,
    }, { signal: expect.any(AbortSignal) });
    await act(async () => old.resolve(preview));
    expect(screen.getByRole('combobox', { name: 'Основная карточка' })).toHaveProperty('value', 'external:2');
    expect(screen.getByRole('combobox', { name: 'Дубль в архив' })).toHaveProperty('value', 'external:1');
    expect(screen.getByRole('button', { name: 'Объединить и архивировать' })).toHaveProperty('disabled', true);
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it.each([
    { affectedLinks: 8 }, { phones: ['79001002030'] }, { emails: ['new@example.test'] },
    { primaryName: 'Новая основная' }, { duplicateName: 'Новый дубль' },
  ])('requires fresh approval if the server preview changed after selection (%j)', async (changed) => {
    const check = vi.mocked(apiService.previewContactMerge);
    const updated = { ...preview, ...changed };
    check.mockResolvedValueOnce(preview).mockResolvedValue(updated);
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await screen.findByText(/Сведения изменились/);
    expect(check).toHaveBeenCalledTimes(2);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
    expect(screen.getByText(`Будет перенесено связей: ${updated.affectedLinks}`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await waitFor(() => expect(apiService.mergeContacts).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0].description).toContain(updated.primaryName);
    expect(confirm.mock.calls[1][0].description).toContain(updated.duplicateName);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('discards the previous approval when the last preview is forbidden', async () => {
    vi.mocked(apiService.previewContactMerge).mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await screen.findByText('Недостаточно прав для выполнения действия.');
    expect(screen.queryByText(/Будет перенесено связей/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Объединить и архивировать' })).toHaveProperty('disabled', true);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('does not submit a merge if a conflict appears at the last check', async () => {
    vi.mocked(apiService.previewContactMerge).mockResolvedValueOnce(preview).mockResolvedValueOnce({
      ...preview, canMerge: false, conflicts: ['Данные карточек несовместимы'],
    });
    render(<ContactMergeModal {...props()} />);
    await selectPair();
    await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await screen.findByText('Данные карточек несовместимы');
    expect(screen.getByRole('button', { name: 'Объединить и архивировать' })).toHaveProperty('disabled', true);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('aborts the last check when the owner changes and discards even a late approval', async () => {
    const pending = deferred<ContactMergePreviewDto>();
    const check = vi.mocked(apiService.previewContactMerge);
    check.mockResolvedValueOnce(preview).mockReturnValueOnce(pending.promise);
    const p = props();
    const view = render(<ContactMergeModal {...p} />);
    await selectPair();
    await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    const signal = check.mock.calls[1][1]?.signal;
    view.rerender(<ContactMergeModal {...p} ownerScope="own" />);
    await act(async () => pending.resolve(preview));
    expect(signal?.aborted).toBe(true);
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
    expect(p.onMerged).not.toHaveBeenCalled();
  });

  it('announces a genuine zero only after a successful retry, not during loading or on error', async () => {
    const initial = deferred<ContactDirectoryItemDto[]>();
    const retry = deferred<ContactDirectoryItemDto[]>();
    vi.mocked(apiService.getContacts).mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    render(<ContactMergeModal {...props()} />);
    const status = screen.getByRole('status', { name: 'Результат поиска дублей' });
    expect(status.textContent).toBe('');
    await act(async () => initial.reject(new Error('synthetic read error')));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' })).toBe(status);
    expect(status.textContent).toBe('');
    expect(screen.queryByRole('heading', { name: 'Возможные совпадения: 0' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить контакты повторно' }));
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' })).toBe(status);
    expect(status.textContent).toBe('');
    expect(screen.getByText('Ищем возможные дубли…')).toBeTruthy();
    await act(async () => retry.resolve([]));
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' })).toBe(status);
    expect(status.textContent).toBe('Групп возможных совпадений: 0.');
    expect(screen.getByRole('heading', { name: 'Возможные совпадения: 0' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(apiService.getContacts).toHaveBeenCalledTimes(2);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('does not announce groups from a previous scope after the new directory settles', async () => {
    const old = deferred<ContactDirectoryItemDto[]>();
    const current = deferred<ContactDirectoryItemDto[]>();
    vi.mocked(apiService.getContacts).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const p = props();
    const view = render(<ContactMergeModal {...p} />);
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' }).textContent).toBe('');
    const oldSignal = vi.mocked(apiService.getContacts).mock.calls[0][1]?.signal;
    view.rerender(<ContactMergeModal {...p} ownerScope="own" />);
    const status = screen.getByRole('status', { name: 'Результат поиска дублей' });
    expect(status.textContent).toBe('');
    await act(async () => current.resolve([contact(3)]));
    expect(status.textContent).toBe('Групп возможных совпадений: 0.');
    await act(async () => old.resolve([
      { ...contact(1), emails: ['old-scope@contacts.test'] },
      { ...contact(2), emails: ['old-scope@contacts.test'] },
    ]));
    expect(oldSignal?.aborted).toBe(true);
    expect(screen.getByRole('status', { name: 'Результат поиска дублей' })).toBe(status);
    expect(status.textContent).toBe('Групп возможных совпадений: 0.');
    expect(apiService.getContacts).toHaveBeenCalledTimes(2);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('CNT-01 searches all active phones and emails on either side without selecting a match', async () => {
    const first = {
      ...contact(4), sourceType: 'client' as const, hasFullProfile: true, phone: '8 915 351-90-50',
      phones: ['+7 (912) 345-67-89'], email: 'first@contacts.test', emails: ['Extra@contacts.test'],
    };
    const second = {
      ...contact(4), phone: '+7 913 345 67 88', phones: ['8 914 345 67 90'],
      email: 'second@contacts.test', emails: ['other@contacts.test'],
    };
    vi.mocked(apiService.getContacts).mockResolvedValueOnce([
      first, second, { ...first, sourceId: 5, isActive: false }, { ...second, sourceId: 6, auditIsDeleted: true },
    ]);
    render(<ContactMergeModal {...props()} />);
    await screen.findByText(/Совпадений не найдено/);
    const main = screen.getByRole('combobox', { name: 'Основная карточка' }) as HTMLSelectElement;
    const other = screen.getByRole('combobox', { name: 'Дубль в архив' }) as HTMLSelectElement;
    const search = (label: string, value: string) => fireEvent.change(screen.getByRole('searchbox', { name: `Поиск. ${label}` }), { target: { value } });
    const values = (select: HTMLSelectElement) => Array.from(select.options, option => option.value);

    search('Основная карточка', '8 (912) 345-67-89');
    expect(values(main)).toEqual(['', 'client:4']);
    expect(main.options[1].textContent).toContain('+7 (912) 345-67-89');
    expect(values(other)).toEqual(['', 'client:4', 'external:4']);
    search('Дубль в архив', '+7 914 345-67-90');
    expect(values(other)).toEqual(['', 'external:4']);
    expect(other.options[1].textContent).toContain('8 914 345 67 90');
    search('Основная карточка', ' EXTRA@CONTACTS.TEST ');
    search('Дубль в архив', 'other@');
    expect(values(main)).toEqual(['', 'client:4']);
    expect(main.options[1].textContent).toContain('Extra@contacts.test');
    expect(values(other)).toEqual(['', 'external:4']);
    expect(other.options[1].textContent).toContain('other@contacts.test');
    search('Основная карточка', '915-351');
    search('Дубль в архив', 'SECOND@');
    expect(values(main)).toEqual(['', 'client:4']);
    expect(values(other)).toEqual(['', 'external:4']);
    expect(main.value).toBe('');
    expect(other.value).toBe('');
    expect(apiService.getContacts).toHaveBeenCalledTimes(1);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('CNT-01 pages equal names independently and keeps exactly one preview when the selected pair is off-page', async () => {
    const items = Array.from({ length: 52 }, (_, i) => ({ ...contact(i + 1), fullName: 'Тёзка' }));
    vi.mocked(apiService.getContacts).mockResolvedValueOnce(items);
    const pending = deferred<ContactMergePreviewDto>();
    vi.mocked(apiService.previewContactMerge).mockReturnValueOnce(pending.promise);
    render(<ContactMergeModal {...props()} />);
    await screen.findByText(/Совпадений не найдено/);
    const main = screen.getByRole('combobox', { name: 'Основная карточка' }) as HTMLSelectElement;
    const other = screen.getByRole('combobox', { name: 'Дубль в архив' }) as HTMLSelectElement;
    const next = (label: string) => screen.getByRole('button', { name: `Следующая страница. ${label}` });
    const previous = (label: string) => screen.getByRole('button', { name: `Предыдущая страница. ${label}` });
    const values = (select: HTMLSelectElement) => Array.from(select.options, option => option.value);

    expect(main.options).toHaveLength(51);
    expect(previous('Основная карточка')).toHaveProperty('disabled', true);
    fireEvent.click(next('Основная карточка'));
    expect(values(main)).toEqual(['', 'external:51', 'external:52']);
    expect(main.options[1].textContent).toContain('#51');
    expect(next('Основная карточка')).toHaveProperty('disabled', true);
    expect(other.options).toHaveLength(51);
    expect(previous('Дубль в архив')).toHaveProperty('disabled', true);
    fireEvent.change(main, { target: { value: 'external:51' } });
    fireEvent.click(next('Дубль в архив'));
    fireEvent.change(other, { target: { value: 'external:52' } });
    await screen.findByText('Проверяем связи и права…');
    const signal = vi.mocked(apiService.previewContactMerge).mock.calls[0][1]?.signal;
    fireEvent.click(previous('Основная карточка'));
    expect(main.options).toHaveLength(52);
    expect(main.value).toBe('external:51');
    expect(other.value).toBe('external:52');
    expect(signal?.aborted).toBe(false);
    await act(async () => pending.resolve(preview));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск. Дубль в архив' }), { target: { value: 'нет такого имени' } });
    expect(values(other)).toEqual(['', 'external:52']);
    expect(other.value).toBe('external:52');
    expect(screen.getByText(/Контакты не найдены\. Выбранная карточка показана отдельно/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск. Дубль в архив' }), { target: { value: '' } });
    expect(previous('Дубль в архив')).toHaveProperty('disabled', true);
    fireEvent.click(next('Дубль в архив'));
    expect(values(other)).toEqual(['', 'external:51', 'external:52']);
    expect(other.value).toBe('external:52');
    expect(screen.getByText('Будет перенесено связей: 3')).toBeTruthy();
    expect(apiService.getContacts).toHaveBeenCalledTimes(1);
    expect(apiService.previewContactMerge).toHaveBeenCalledTimes(1);
    expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'external', primarySourceId: 51, duplicateSourceType: 'external', duplicateSourceId: 52,
    }, expect.objectContaining({ signal }));
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('CNT-01 filters before paging a 10,000-card directory and reaches the last match without more reads', async () => {
    const items = Array.from({ length: 10_000 }, (_, i) => ({
      ...contact(i + 1), phones: [], emails: i >= 9_949 ? [`batch-${i}@contacts.test`] : [],
    }));
    vi.mocked(apiService.getContacts).mockResolvedValueOnce(items);
    render(<ContactMergeModal {...props()} />);
    await screen.findByText(/Совпадений не найдено/);
    const main = screen.getByRole('combobox', { name: 'Основная карточка' }) as HTMLSelectElement;
    expect(main.options).toHaveLength(51);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск. Основная карточка' }), { target: { value: 'batch-' } });
    expect(main.options[1].value).toBe('external:9950');
    expect(screen.getByText('1–50 из 51')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница. Основная карточка' }));
    expect(main.options).toHaveLength(2);
    expect(main.options[1].value).toBe('external:10000');
    expect(screen.getByText('51–51 из 51')).toBeTruthy();
    expect(apiService.getContacts).toHaveBeenCalledTimes(1);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('merge owner: disabled access starts no directory read', () => {
    render(<ContactMergeModal {...props()} enabled={false} />);
    expect(apiService.getContacts).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('merge owner: a new scope discards and aborts the previous contacts response', async () => {
    const old = deferred<ContactDirectoryItemDto[]>(); vi.mocked(apiService.getContacts).mockReturnValueOnce(old.promise).mockResolvedValueOnce([contact(3)]);
    const p = props(); const view = render(<ContactMergeModal {...p} />);
    await waitFor(() => expect(apiService.getContacts).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getContacts).mock.calls[0][1]?.signal;
    view.rerender(<ContactMergeModal {...p} ownerScope="own" />); await screen.findAllByRole('option', { name: /Контакт 3/ });
    await act(async () => old.resolve([contact(1)]));
    expect(signal?.aborted).toBe(true); expect(screen.queryByRole('option', { name: /Контакт 1/ })).toBeNull();
  });
  it('merge pair: changing the duplicate cancels and rejects an obsolete successful preview', async () => {
    const old = deferred<ContactMergePreviewDto>(); vi.mocked(apiService.previewContactMerge).mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ...preview, canMerge: false, affectedLinks: 8, conflicts: ['Новая пара запрещена'] });
    render(<ContactMergeModal {...props()} />); await selectPair(); await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.previewContactMerge).mock.calls[0][1]?.signal;
    fireEvent.change(screen.getByRole('combobox', { name: 'Дубль в архив' }), { target: { value: 'external:3' } });
    await screen.findByText('Новая пара запрещена'); await act(async () => old.resolve(preview));
    expect(signal?.aborted).toBe(true); expect(screen.getByText('Будет перенесено связей: 8')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Объединить и архивировать' }).matches(':disabled')).toBe(true);
  });
  it('merge pair: an invalid pair stops the pending indicator and cannot merge a previous result', async () => {
    const pending = deferred<ContactMergePreviewDto>(); vi.mocked(apiService.previewContactMerge).mockReturnValueOnce(pending.promise);
    render(<ContactMergeModal {...props()} />); await selectPair(); await screen.findByText('Проверяем связи и права…');
    fireEvent.change(screen.getByRole('combobox', { name: 'Дубль в архив' }), { target: { value: 'external:1' } });
    expect(screen.queryByText('Проверяем связи и права…')).toBeNull(); await act(async () => pending.resolve(preview));
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' })); expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });
  it('merge confirmation: another scope never dispatches an approved old pair', async () => {
    const approval = deferred<boolean>(); confirm.mockReturnValueOnce(approval.promise);
    const p = props(); const view = render(<ContactMergeModal {...p} />); await selectPair(); await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    view.rerender(<ContactMergeModal {...p} ownerScope="own" />); expect(confirm.mock.calls[0][0].signal.aborted).toBe(true);
    await act(async () => approval.resolve(true));
    expect(apiService.mergeContacts).not.toHaveBeenCalled(); expect(p.onMerged).not.toHaveBeenCalled();
  });
  it('merge session: replaced login rejects a held confirmation before another render', async () => {
    const session = documentCopyTestSession();
    try {
      const approval = deferred<boolean>(); confirm.mockReturnValueOnce(approval.promise);
      render(<ContactMergeModal {...props()} />); await selectPair(); await screen.findByText('Будет перенесено связей: 3');
      fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' })); session.replace('login');
      await act(async () => approval.resolve(true)); expect(apiService.mergeContacts).not.toHaveBeenCalled();
    } finally { session.restore(); }
  });
  it('merge result: an already dispatched old merge cannot close or update the replacement window', async () => {
    const pending = deferred<ContactMergePreviewDto>(); vi.mocked(apiService.mergeContacts).mockReturnValueOnce(pending.promise);
    const p = props(); const view = render(<ContactMergeModal {...p} />); await selectPair(); await screen.findByText('Будет перенесено связей: 3');
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' })); await waitFor(() => expect(apiService.mergeContacts).toHaveBeenCalledTimes(1));
    view.rerender(<ContactMergeModal {...p} ownerScope="own" />); await act(async () => pending.resolve(preview));
    expect(p.onMerged).not.toHaveBeenCalled(); expect(p.onClose).not.toHaveBeenCalled(); expect(success).not.toHaveBeenCalled();
  });
  it('merge current: one confirmation freezes selection and allows an explicit retry after failure', async () => {
    const approval = deferred<boolean>(); confirm.mockReturnValueOnce(approval.promise).mockResolvedValue(true);
    vi.mocked(apiService.mergeContacts).mockRejectedValueOnce(new Error('Повторите объединение')).mockResolvedValueOnce(preview);
    const p = props(); render(<ContactMergeModal {...p} />); await selectPair(); await screen.findByText('Будет перенесено связей: 3');
    const button = screen.getByRole('button', { name: 'Объединить и архивировать' }); fireEvent.click(button); fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(1);
    const select = screen.getByRole('combobox', { name: 'Дубль в архив' }); expect(select.matches(':disabled')).toBe(true);
    fireEvent.change(select, { target: { value: 'external:3' } }); await act(async () => approval.resolve(true));
    expect((select as HTMLSelectElement).value).toBe('external:2'); expect(screen.getByText('Повторите объединение')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' })); await waitFor(() => expect(p.onMerged).toHaveBeenCalledTimes(1));
    expect(apiService.mergeContacts).toHaveBeenLastCalledWith({ primarySourceType: 'external', primarySourceId: 1, duplicateSourceType: 'external', duplicateSourceId: 2 });
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });
  it('merge retry: failed preview is repeated only on request and restores the same selected pair', async () => {
    vi.mocked(apiService.previewContactMerge).mockRejectedValueOnce(new Error('HTTP 403 - Проверка запрещена')).mockResolvedValueOnce(preview);
    render(<ContactMergeModal {...props()} />); await selectPair(); await screen.findByText('Недостаточно прав для выполнения действия.');
    expect(apiService.previewContactMerge).toHaveBeenCalledTimes(1); fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    await screen.findByText('Будет перенесено связей: 3'); expect(apiService.previewContactMerge).toHaveBeenCalledTimes(2); expect(apiService.getContacts).toHaveBeenCalledTimes(1);
  });
  it('merge read retry: an unavailable directory has an explicit retry without a preview or mutation', async () => {
    vi.mocked(apiService.getContacts).mockRejectedValueOnce(new Error('Каталог недоступен')).mockResolvedValueOnce([contact(1), contact(2)]);
    render(<ContactMergeModal {...props()} />);
    await screen.findByText('Каталог недоступен');
    expect(screen.queryByText(/Совпадений не найдено/)).toBeNull();
    expect(screen.queryByText(/Возможные совпадения/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить контакты повторно' }));
    await screen.findByText(/Совпадений не найдено/);
    await screen.findAllByRole('option', { name: /Контакт 1/ }); expect(apiService.getContacts).toHaveBeenCalledTimes(2); expect(apiService.previewContactMerge).not.toHaveBeenCalled();
  });
  it('merge parent render: an unchanged read owner object and refreshed token retain one directory read', async () => {
    const session = documentCopyTestSession();
    function Parent() { const owner = useDocumentDeliveryOwner('parent'); return <ContactMergeModal {...p} readOwner={owner} />; }
    const p = props();
    try {
      const view = render(<Parent />); await selectPair(); await screen.findByText('Будет перенесено связей: 3');
      session.refresh(); view.rerender(<Parent />);
      expect(apiService.getContacts).toHaveBeenCalledTimes(1); expect(apiService.previewContactMerge).toHaveBeenCalledTimes(1);
      expect((screen.getByRole('combobox', { name: 'Дубль в архив' }) as HTMLSelectElement).value).toBe('external:2');
    } finally { session.restore(); }
  });
  it('merge close: aborts a pending contacts search and the reopened dialog only shows its own result', async () => {
    const old = deferred<ContactDirectoryItemDto[]>();
    const next = deferred<ContactDirectoryItemDto[]>();
    const getContacts = vi.mocked(apiService.getContacts);
    getContacts.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const p = props();

    function Host() {
      const [open, setOpen] = useState(false);
      return open
        ? <ContactMergeModal {...p} onClose={() => setOpen(false)} />
        : <button type="button" onClick={() => setOpen(true)}>Объединить дубли</button>;
    }

    render(<Host />);
    expect(getContacts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить дубли' }));
    expect(await screen.findByText('Ищем возможные дубли…')).toBeTruthy();
    expect(getContacts).toHaveBeenCalledTimes(1);
    const oldSignal = getContacts.mock.calls[0][1]?.signal;
    expect(oldSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть объединение' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(oldSignal?.aborted).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Объединить дубли' }));
    expect(await screen.findByText('Ищем возможные дубли…')).toBeTruthy();
    expect(getContacts).toHaveBeenCalledTimes(2);
    const nextSignal = getContacts.mock.calls[1][1]?.signal;
    expect(nextSignal).not.toBe(oldSignal);

    // Мок может ответить после отмены. Новый поиск всё ещё должен ждать своего ответа.
    await act(async () => old.resolve([contact(1)]));
    expect(screen.getByText('Ищем возможные дубли…')).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Контакт 1/ })).toBeNull();
    expect(nextSignal?.aborted).toBe(false);

    const emails = ['current-duplicate@contacts.test'];
    await act(async () => next.resolve([{ ...contact(2), emails }, { ...contact(3), emails }]));
    expect(screen.getByRole('button', { name: /Основная — Контакт 2 · Дубль — Контакт 3/ })).toBeTruthy();
    expect(screen.queryByText('Ищем возможные дубли…')).toBeNull();
    expect(screen.queryByRole('option', { name: /Контакт 1/ })).toBeNull();
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
    expect(p.onMerged).not.toHaveBeenCalled();
  });
  it('merge close: closing aborts a pending preview and suppresses its late error in a mounted host', async () => {
    const pending = deferred<ContactMergePreviewDto>(); vi.mocked(apiService.previewContactMerge).mockReturnValueOnce(pending.promise);
    const p = props(); render(<ContactMergeModal {...p} />); await selectPair(); await screen.findByText('Проверяем связи и права…');
    const signal = vi.mocked(apiService.previewContactMerge).mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' })); await act(async () => pending.reject(new Error('Прежняя ошибка')));
    expect(p.onClose).toHaveBeenCalledTimes(1); expect(signal?.aborted).toBe(true); expect(screen.queryByRole('dialog')).toBeNull();
  });
});
