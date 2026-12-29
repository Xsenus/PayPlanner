import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactEditorModal } from './ContactEditorModal';
import { apiService, type ContactDirectoryItemDto, type UpsertExternalContactRequestDto } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const requiredFields = vi.hoisted(() => new Set<string>());
vi.mock('../../hooks/useToast', () => ({ useToast: () => toasts }));
vi.mock('../../hooks/useFormRequirements', () => ({ useFormRequirements: () => ({ isRequired: (key: string) => requiredFields.has(key) }) }));
vi.mock('../ui/ObjectAuditModal', () => ({ ObjectAuditLauncher: () => null }));
vi.mock('../../services/api', () => ({ apiService: { updateExternalContact: vi.fn(), updateClientContact: vi.fn(), createExternalContact: vi.fn() } }));
const contact = (sourceId: number): ContactDirectoryItemDto => ({ sourceId, sourceType: 'external', category: 'external', contactType: 'Person', fullName: `Контакт ${sourceId}`, roles: ['Contact'], hasFullProfile: false, phones: [], emails: [], isActive: true, syncToPhonebook: false });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((finish, fail) => { resolve = finish; reject = fail; }); return { promise, resolve, reject }; }
function props() { return { open: true, mode: 'edit-external' as const, contact: contact(1), legalEntities: [], responsibles: [], canManageResponsible: false, ownerScope: 'all', onClose: vi.fn(), onSaved: vi.fn() }; }
describe('Contact editor operation owner', () => {
 beforeEach(() => { vi.resetAllMocks(); requiredFields.clear(); localStorage.clear(); vi.mocked(apiService.updateExternalContact).mockResolvedValue(contact(1)); });
 describe('external contact from a search', () => {
  const createProps = () => ({
   ...props(), mode: 'create-external' as const, contact: null, initialSearch: '  Новый контакт из поиска  ',
   onBeforeCreate: vi.fn<(payload: UpsertExternalContactRequestDto) => Promise<boolean>>(),
  });
  const save = () => fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));

  it.each([['user@example.test', 'Email'], ['+7 (000) 000-00-00', 'Телефоны'], ['999 111-22-33', 'Телефоны']])('puts a search by %s into the correct field and still requires a name', (search, field) => {
   const p = createProps();
   render(<ContactEditorModal {...p} compactParticipant initialSearch={search} />);
   expect(screen.getByLabelText(field)).toHaveProperty('value', search);
   expect(screen.getByLabelText(/^ФИО/)).toHaveProperty('value', '');
   save();
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
   expect(p.onBeforeCreate).not.toHaveBeenCalled();
  });

  it.each([
   { search: '1234567890', inn: true },
   { search: '1234567890', inn: false },
   { search: '000000000000', inn: true },
   { search: '000000000000', inn: false },
  ])('keeps $search unassigned until a phone or organization INN is chosen (INN $inn)', async ({ search, inn }) => {
   const p = createProps();
   p.onBeforeCreate.mockResolvedValue(false);
   render(<ContactEditorModal {...p} compactParticipant initialSearch={search} />);
   expect(screen.getByLabelText(/^ФИО/)).toHaveProperty('value', '');
   expect(screen.getByLabelText('Телефоны')).toHaveProperty('value', '');
   if (inn) {
    fireEvent.change(screen.getByLabelText('Тип контакта'), { target: { value: 'Organization' } });
    expect(screen.getByLabelText('ИНН')).toHaveProperty('value', '');
   }
   fireEvent.click(screen.getByRole('button', { name: inn ? 'Вставить в ИНН' : 'Вставить в телефон' }));
   fireEvent.change(screen.getByLabelText(inn ? /^Название организации/ : /^ФИО/), { target: { value: 'Пример' } });
   save();
   await waitFor(() => expect(p.onBeforeCreate).toHaveBeenCalledWith(expect.objectContaining({
    fullName: 'Пример', inn: inn ? search : null, phone: inn ? null : search, phones: inn ? [] : [search],
   })));
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });

  it('seeds a new draft only once and leaves every edit in place when a match stops creation', async () => {
   const p = createProps();
   p.onBeforeCreate.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
   vi.mocked(apiService.createExternalContact).mockResolvedValue(contact(2));
   const view = render(<ContactEditorModal {...p} />);
   fireEvent.change(screen.getByDisplayValue('Новый контакт из поиска'), { target: { value: '  Исправленное имя  ' } });
   fireEvent.change(screen.getByLabelText('Телефоны'), { target: { value: '123, 456; 123' } });
   fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'contact@local.invalid' } });
   view.rerender(<ContactEditorModal {...p} initialSearch="Другой поисковый запрос" />);
   save();
   await waitFor(() => expect(screen.getByTestId('contact-editor-fields')).toHaveProperty('disabled', false));
   expect(p.onBeforeCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    fullName: 'Исправленное имя', phones: ['123', '456'], phone: '123', emails: ['contact@local.invalid'], email: 'contact@local.invalid',
   }));
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
   expect(p.onClose).not.toHaveBeenCalled(); expect(p.onSaved).not.toHaveBeenCalled();
   expect(toasts.success).not.toHaveBeenCalled(); expect(toasts.error).not.toHaveBeenCalled();
   expect(screen.getByLabelText('ФИО')).toHaveProperty('value', '  Исправленное имя  ');
   expect(screen.getByLabelText('Телефоны')).toHaveProperty('value', '123');
   expect(screen.getByLabelText('Телефон 2')).toHaveProperty('value', '456');
   expect(screen.getByLabelText('Телефон 3')).toHaveProperty('value', '123');
   expect(screen.getByLabelText('Email')).toHaveProperty('value', 'contact@local.invalid');
   fireEvent.change(screen.getByLabelText('ФИО'), { target: { value: 'Уточнённое имя' } });
   save();
   await waitFor(() => expect(p.onSaved).toHaveBeenCalledExactlyOnceWith(contact(2)));
   expect(p.onBeforeCreate).toHaveBeenCalledTimes(2);
   expect(p.onBeforeCreate.mock.calls[1][0].fullName).toBe('Уточнённое имя');
   expect(apiService.createExternalContact).toHaveBeenCalledExactlyOnceWith(p.onBeforeCreate.mock.calls[1][0]);
   expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it('holds the save lock across the check and the write and accepts a same-user refresh', async () => {
   const session = documentCopyTestSession();
   try {
    const p = createProps(); const check = deferred<boolean>(); const write = deferred<ContactDirectoryItemDto>();
    p.onBeforeCreate.mockReturnValueOnce(check.promise);
    vi.mocked(apiService.createExternalContact).mockReturnValueOnce(write.promise);
    const view = render(<ContactEditorModal {...p} />);
    save(); save();
    expect(p.onBeforeCreate).toHaveBeenCalledTimes(1);
    expect(apiService.createExternalContact).not.toHaveBeenCalled();
    expect(screen.getByLabelText('ФИО').matches(':disabled')).toBe(true);
    session.refresh(); view.rerender(<ContactEditorModal {...p} />);
    await act(async () => check.resolve(true));
    save();
    expect(apiService.createExternalContact).toHaveBeenCalledExactlyOnceWith(p.onBeforeCreate.mock.calls[0][0]);
    expect(p.onBeforeCreate).toHaveBeenCalledTimes(1); expect(p.onSaved).not.toHaveBeenCalled();
    await act(async () => write.resolve(contact(2)));
    expect(p.onSaved).toHaveBeenCalledExactlyOnceWith(contact(2)); expect(p.onClose).toHaveBeenCalledTimes(1);
   } finally { session.restore(); }
  });

  it.each(['cancel', 'unmount', 'scope', 'parent', 'denied', 'login', 'actor', 'logout'] as const)(
   'never creates from an obsolete check after %s', async change => {
    const session = documentCopyTestSession();
    try {
     const p = createProps(); const check = deferred<boolean>();
     let current = true;
     const editorOwner = { scope: 'case', capture: () => ({ isCurrent: () => current }) };
     p.onBeforeCreate.mockReturnValueOnce(check.promise);
     const view = render(<ContactEditorModal {...p} editorOwner={editorOwner} />);
     save();
     expect(p.onBeforeCreate).toHaveBeenCalledTimes(1);
     if (change === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
     else if (change === 'unmount') view.unmount();
     else if (change === 'scope') view.rerender(<ContactEditorModal {...p} editorOwner={editorOwner} ownerScope="next" initialSearch="Другой контакт" />);
     else if (change === 'parent') current = false;
     else if (change === 'denied') view.rerender(<ContactEditorModal {...p} editorOwner={editorOwner} allowSave={false} />);
     else session.replace(change);
     await act(async () => check.resolve(true));
     expect(apiService.createExternalContact).not.toHaveBeenCalled();
     expect(p.onSaved).not.toHaveBeenCalled(); expect(p.onClose).toHaveBeenCalledTimes(change === 'cancel' ? 1 : 0);
     expect(toasts.success).not.toHaveBeenCalled(); expect(toasts.error).not.toHaveBeenCalled();
     if (change === 'scope') expect(screen.getByDisplayValue('Другой контакт').matches(':disabled')).toBe(false);
    } finally { session.restore(); }
   },
  );

  it('validates the name before checking and keeps the draft on check failure', async () => {
   const p = createProps();
   p.onBeforeCreate.mockRejectedValueOnce(new Error('Не удалось проверить каталог'));
   render(<ContactEditorModal {...p} initialSearch="   " />);
   save();
   expect(p.onBeforeCreate).not.toHaveBeenCalled();
   fireEvent.change(screen.getByLabelText('ФИО'), { target: { value: 'Черновик' } });
   save();
   await screen.findByText('Не удалось проверить каталог');
   expect(screen.getByDisplayValue('Черновик').matches(':disabled')).toBe(false);
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
   expect(p.onSaved).not.toHaveBeenCalled(); expect(p.onClose).not.toHaveBeenCalled();
  });

  it.each(['trigger', 'option', 'search'] as const)('closes only the participant select on Escape from its %s', async source => {
   const p = createProps();
   const closeCase = vi.fn();
   const searchable = source === 'search';
   const legalEntities = Array.from({ length: 13 }, (_, index) => ({
    id: index + 1, shortName: `Организация ${index + 1}`,
   } as import('../../types').LegalEntitySummary));
   render(
    <div role="dialog" aria-label="Дело" onKeyDown={event => { if (event.key === 'Escape') closeCase(); }}>
     <ContactEditorModal {...p} compactParticipant canViewLegalEntities={searchable} legalEntities={legalEntities} />
    </div>,
   );
   fireEvent.change(screen.getByLabelText('ФИО'), { target: { value: 'Несохранённый контакт' } });
   const trigger = searchable
    ? screen.getByRole('combobox', { name: /^Организация/ })
    : screen.getByRole('combobox');
   trigger.focus();
   fireEvent.keyDown(trigger, { key: 'ArrowDown' });
   expect(screen.getByRole('listbox')).toBeTruthy();
   const target = source === 'trigger' ? trigger
    : searchable ? screen.getByPlaceholderText('Поиск по списку')
    : screen.getByRole('option', { name: 'Физическое лицо' });
   target.focus();
   fireEvent.keyDown(target, { key: 'Escape' });
   expect(screen.queryByRole('listbox')).toBeNull();
   expect(trigger.getAttribute('aria-expanded')).toBe('false');
   expect(p.onClose).not.toHaveBeenCalled();
   expect(closeCase).not.toHaveBeenCalled();
   expect(screen.getByLabelText('ФИО')).toHaveProperty('value', 'Несохранённый контакт');
   await waitFor(() => expect(document.activeElement).toBe(trigger));

   fireEvent.keyDown(trigger, { key: 'Escape' });
   expect(p.onClose).toHaveBeenCalledTimes(1);
   expect(closeCase).not.toHaveBeenCalled();
   expect(p.onBeforeCreate).not.toHaveBeenCalled();
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });

  it('keeps focus in the compact form, hides unavailable optional links and allows cancelling the lookup', async () => {
   const p = createProps(); const check = deferred<boolean>();
   p.onBeforeCreate.mockReturnValueOnce(check.promise);
   render(<ContactEditorModal {...p} compactParticipant canViewLegalEntities={false} />);
   const dialog = screen.getByRole('dialog', { name: 'Новый контакт' });
   expect(document.activeElement).toBe(screen.getByLabelText('ФИО'));
   expect(screen.queryByTestId('contact-legal-entity-select')).toBeNull();
   expect(screen.queryByText('Организация из быстрых контактов')).toBeNull();
   expect(screen.getByText(/не даёт прав в CRM/)).toBeTruthy();
   save();
   expect(screen.getByRole('button', { name: 'Отмена' })).toHaveProperty('disabled', false);
   fireEvent.keyDown(dialog, { key: 'Escape' });
   await act(async () => check.resolve(true));
   expect(p.onClose).toHaveBeenCalledTimes(1);
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });

  it('shows required links and explains both access denials in the participant editor', () => {
   const p = createProps();
   requiredFields.add('LegalEntityId'); requiredFields.add('ResponsibleUserId');
   render(<ContactEditorModal {...p} compactParticipant canViewLegalEntities={false} />);
   expect(screen.getByTestId('contact-legal-entity-select')).toHaveProperty('disabled', true);
   expect(screen.getByText(/нет доступа к справочнику юридических лиц/)).toBeTruthy();
   expect(screen.getByText(/нет права назначать ответственного/)).toBeTruthy();
   expect(screen.getByRole('button', { name: /Сохранить/ })).toHaveProperty('disabled', true);
   save();
   expect(p.onBeforeCreate).not.toHaveBeenCalled(); expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });

  it('passes the required entity and responsible IDs when available and hides the absent quick directory', async () => {
   const p = createProps();
   requiredFields.add('LegalEntityId'); requiredFields.add('ResponsibleUserId');
   p.onBeforeCreate.mockResolvedValue(false);
   render(<ContactEditorModal {...p} compactParticipant canManageResponsible
    legalEntities={[{ id: 301, shortName: 'Тестовое юрлицо' } as import('../../types').LegalEntitySummary]}
    responsibles={[{ id: 9, fullName: 'Сотрудник' } as import('../../types').ActResponsible]} />);
   expect(screen.queryByText('Организация из быстрых контактов')).toBeNull();
   save(); expect(screen.getByText('Выберите юридическое лицо.')).toBeTruthy();
   fireEvent.change(screen.getByTestId('contact-legal-entity-select'), { target: { value: '301' } });
   save(); expect(screen.getByText('Выберите ответственного.')).toBeTruthy();
   expect(p.onBeforeCreate).not.toHaveBeenCalled();
   fireEvent.change(screen.getByTestId('contact-responsible-select'), { target: { value: '9' } });
   save();
   await waitFor(() => expect(p.onBeforeCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ legalEntityId: 301, responsibleUserId: 9 })));
   expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });

  it('blocks Escape, close and cancel only during the compact creation POST', async () => {
   const p = createProps(); const post = deferred<ContactDirectoryItemDto>();
   p.onBeforeCreate.mockResolvedValue(true);
   vi.mocked(apiService.createExternalContact).mockReturnValueOnce(post.promise);
   render(<ContactEditorModal {...p} compactParticipant />);
   save();
   await waitFor(() => expect(apiService.createExternalContact).toHaveBeenCalledTimes(1));
   for (const name of ['Закрыть', 'Отмена']) {
    const button = screen.getByRole('button', { name });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
   }
   fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
   save();
   expect(p.onClose).not.toHaveBeenCalled(); expect(apiService.createExternalContact).toHaveBeenCalledTimes(1);
   await act(async () => post.resolve(contact(2)));
   expect(p.onSaved).toHaveBeenCalledExactlyOnceWith(contact(2));
   expect(toasts.success).toHaveBeenCalledTimes(1); expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it.each(['empty', 'wrong source', 'wrong id', 'invalid name', 'inactive', 'network', 'server error'] as const)(
   'does not report compact creation success for %s', async failure => {
    const p = createProps(); p.onBeforeCreate.mockResolvedValue(true);
    const create = vi.mocked(apiService.createExternalContact);
    if (failure === 'network') create.mockRejectedValueOnce(new TypeError('Network error'));
    else if (failure === 'server error') create.mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { status: 503 }));
    else if (failure === 'empty') create.mockResolvedValueOnce(undefined as unknown as ContactDirectoryItemDto);
    else create.mockResolvedValueOnce({
     ...contact(2), sourceId: failure === 'wrong id' ? 0 : 2, fullName: failure === 'invalid name' ? ' ' : 'Имя',
     sourceType: failure === 'wrong source' ? 'client' : 'external', isActive: failure !== 'inactive',
    });
    render(<ContactEditorModal {...p} compactParticipant />);
    save();
    await screen.findByText(/Проверьте справочник перед повторным созданием/);
    expect(create).toHaveBeenCalledTimes(1); expect(p.onSaved).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled(); expect(toasts.success).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Отмена' })).toHaveProperty('disabled', false);
    expect(screen.getByDisplayValue('Новый контакт из поиска').matches(':disabled')).toBe(false);
   },
  );

  it('keeps an explicit participant API refusal distinct from an uncertain response', async () => {
   const p = createProps(); p.onBeforeCreate.mockResolvedValue(true);
   vi.mocked(apiService.createExternalContact).mockRejectedValueOnce(Object.assign(new Error('Проверьте данные контакта'), { status: 400 }));
   render(<ContactEditorModal {...p} compactParticipant />);
   save();
   await screen.findByText('Проверьте данные контакта');
   expect(screen.queryByText(/Проверьте справочник перед повторным созданием/)).toBeNull();
   expect(p.onSaved).not.toHaveBeenCalled();
  });

  it.each(['edit-client', 'edit-external'] as const)('ignores creation options in %s', async mode => {
   const p = props(); const check = vi.fn().mockResolvedValue(false);
   vi.mocked(apiService.updateClientContact).mockResolvedValue(p.contact);
   render(<ContactEditorModal {...p} mode={mode} initialSearch="Другое имя" onBeforeCreate={check} />);
   expect(screen.getByDisplayValue(p.contact.fullName)).toBeTruthy();
   save();
   await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
   expect(check).not.toHaveBeenCalled(); expect(apiService.createExternalContact).not.toHaveBeenCalled();
  });
 });
 it.each(['create-external', 'edit-external', 'edit-client'] as const)('keeps the full %s draft when Escape closes the organization menu', async mode => {
  const p = props();
  const item = mode === 'create-external' ? null : {
   ...p.contact, sourceType: mode === 'edit-client' ? 'client' as const : 'external' as const,
  };
  const parentEscape = vi.fn();
  render(
   <div onKeyDown={event => { if (event.key === 'Escape') parentEscape(); }}>
    <ContactEditorModal {...p} mode={mode} contact={item} />
   </div>,
  );
  fireEvent.change(screen.getByLabelText('ФИО'), { target: { value: 'Черновик контакта' } });
  const trigger = screen.getByRole('combobox', { name: /^Организация\./ });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const option = screen.getByRole('option', { name: 'Без привязки' });
  option.focus();
  fireEvent.keyDown(option, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(p.onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText('ФИО')).toHaveProperty('value', 'Черновик контакта');
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(p.onClose).toHaveBeenCalledTimes(1);
  expect(parentEscape).not.toHaveBeenCalled();
  expect(p.onSaved).not.toHaveBeenCalled();
 });
 it('puts an existing primary number and email first even when they were stored second', () => {
  const p = props();
  const item = { ...contact(1), phone: '222', phones: ['111', '222'],
   email: 'two@local.invalid', emails: ['one@local.invalid', 'two@local.invalid'] };
  render(<ContactEditorModal {...p} contact={item} />);
  expect(screen.getByLabelText('Телефоны')).toHaveProperty('value', '222');
  expect(screen.getByLabelText('Телефон 2')).toHaveProperty('value', '111');
  expect(screen.getByLabelText('Email')).toHaveProperty('value', 'two@local.invalid');
  expect(screen.getByLabelText('Email 2')).toHaveProperty('value', 'one@local.invalid');
  expect(screen.getByText('Первый заполненный номер будет основным.')).toBeTruthy();
  expect(p.onSaved).not.toHaveBeenCalled();
 });
 it.each(['edit-external', 'edit-client'] as const)('edits individual rows in %s and promotes the first remaining contact values', async mode => {
  const p = props();
  const item = {
   ...contact(1), sourceType: mode === 'edit-client' ? 'client' as const : 'external' as const,
   phone: '111', phones: ['111', '222'], email: 'one@local.invalid', emails: ['one@local.invalid', 'two@local.invalid'],
  };
  const endpoint = mode === 'edit-client' ? apiService.updateClientContact : apiService.updateExternalContact;
  vi.mocked(endpoint).mockResolvedValue(item);
  render(<ContactEditorModal {...p} mode={mode} contact={item} />);
  expect(screen.getByLabelText('Телефон 2')).toHaveProperty('value', '222');
  expect(screen.getByLabelText('Email 2')).toHaveProperty('value', 'two@local.invalid');
  fireEvent.click(screen.getByRole('button', { name: 'Добавить телефон' }));
  expect(document.activeElement).toBe(screen.getByLabelText('Телефон 3'));
  fireEvent.change(screen.getByLabelText('Телефон 3'), { target: { value: '333' } });
  fireEvent.click(screen.getByRole('button', { name: 'Добавить email' }));
  expect(document.activeElement).toBe(screen.getByLabelText('Email 3'));
  fireEvent.change(screen.getByLabelText('Email 3'), { target: { value: 'three@local.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Удалить телефон 1' }));
  expect(document.activeElement).toBe(screen.getByLabelText('Телефоны'));
  fireEvent.click(screen.getByRole('button', { name: 'Удалить email 1' }));
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(endpoint).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({
   phone: '222', phones: ['222', '333'], email: 'two@local.invalid', emails: ['two@local.invalid', 'three@local.invalid'],
  })));
 });

 it('preserves primary-only data and inserts pasted lists without replacing other rows', async () => {
  const p = props();
  const item = { ...contact(1), phone: '111', phones: ['222'], email: 'old@local.invalid' };
  render(<ContactEditorModal {...p} contact={item} />);
  expect(screen.getByLabelText('Телефоны')).toHaveProperty('value', '111');
  expect(screen.getByLabelText('Email')).toHaveProperty('value', 'old@local.invalid');
  expect(screen.getByText('Связь с карточкой юридического лица в CRM.')).toBeTruthy();
  expect(screen.getByText('Связь с организацией из справочника контактов.')).toBeTruthy();
  fireEvent.paste(screen.getByLabelText('Телефоны'), { clipboardData: { getData: () => '333\r\n 444; 111, 555\n' } });
  expect(screen.getByLabelText('Телефон 2')).toHaveProperty('value', '333');
  expect(screen.getByLabelText('Телефон 6')).toHaveProperty('value', '222');
  fireEvent.click(screen.getByRole('button', { name: 'Добавить email' }));
  fireEvent.paste(screen.getByLabelText('Email 2'), { clipboardData: { getData: () => 'a@local.invalid\nb@local.invalid' } });
  expect(screen.getByLabelText('Email 3')).toHaveProperty('value', 'b@local.invalid');
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(apiService.updateExternalContact).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({
   phone: '111', phones: ['111', '333', '444', '555', '222'],
   email: 'old@local.invalid', emails: ['old@local.invalid', 'a@local.invalid', 'b@local.invalid'],
  })));
 });

 it('retains an empty input after removing the last value and sends empty lists', async () => {
  const p = props();
  render(<ContactEditorModal {...p} contact={{ ...contact(1), phones: ['111'], emails: ['old@local.invalid'] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Удалить телефон 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Удалить email 1' }));
  expect(screen.getByLabelText('Телефоны')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Email')).toHaveProperty('value', '');
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(apiService.updateExternalContact).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({
   phone: null, phones: [], email: null, emails: [],
  })));
 });

 it('contact editor baseline: late save of another contact never closes or refreshes the new editor', async () => {
  const pending = deferred<ContactDirectoryItemDto>(); vi.mocked(apiService.updateExternalContact).mockReturnValueOnce(pending.promise);
  const p = props(); const view = render(<ContactEditorModal {...p} />); await screen.findByDisplayValue('Контакт 1'); fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  view.rerender(<ContactEditorModal {...p} contact={contact(2)} ownerScope="own" />); await screen.findByDisplayValue('Контакт 2');
  await act(async () => pending.resolve(contact(1)));
  expect(p.onSaved).not.toHaveBeenCalled(); expect(p.onClose).not.toHaveBeenCalled(); expect(toasts.success).not.toHaveBeenCalled();
 });
 it('contact editor baseline: replaced login blocks a held save before the parent rerenders', async () => {
  const session = documentCopyTestSession(); try { const p = props(); render(<ContactEditorModal {...p} />); await screen.findByDisplayValue('Контакт 1'); session.replace('login'); fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); expect(apiService.updateExternalContact).not.toHaveBeenCalled(); } finally { session.restore(); }
 });
 it('contact editor baseline: close invalidates a pending save even when the controlled host keeps it mounted', async () => {
  const pending = deferred<ContactDirectoryItemDto>(); vi.mocked(apiService.updateExternalContact).mockReturnValueOnce(pending.promise);
  const p = props(); render(<ContactEditorModal {...p} />); await screen.findByDisplayValue('Контакт 1'); fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); fireEvent.click(screen.getByRole('button', { name: 'Отмена' })); expect(p.onClose).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(contact(1))); expect(p.onSaved).not.toHaveBeenCalled(); expect(p.onClose).toHaveBeenCalledTimes(1);
 });
 it.each(['create-external', 'edit-external', 'edit-client'] as const)('contact editor current save: %s keeps its API and payload', async mode => {
  const p = props(); const item = { ...p.contact, sourceType: mode === 'edit-client' ? 'client' as const : 'external' as const, legalEntityId: 301, responsibleUserId: 9, phones: ['+70000000000'], emails: ['contact@local.invalid'] };
  const endpoint = mode === 'create-external' ? apiService.createExternalContact : mode === 'edit-client' ? apiService.updateClientContact : apiService.updateExternalContact;
  vi.mocked(endpoint).mockResolvedValue(item);
  render(<ContactEditorModal {...p} mode={mode} contact={item} />);
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledWith(item));
  const payload = { fullName: 'Контакт 1', phone: '+70000000000', email: 'contact@local.invalid', legalEntityId: 301 };
  if (mode === 'create-external') expect(apiService.createExternalContact).toHaveBeenCalledWith(expect.objectContaining(payload));
  else expect(endpoint).toHaveBeenCalledWith(1, expect.objectContaining(payload));
  expect(p.onClose).toHaveBeenCalledTimes(1); expect(toasts.success).toHaveBeenCalledTimes(1);
 });
 it('contact editor current save: failure preserves edits and a retry submits once while fields stay disabled', async () => {
  const pending = deferred<ContactDirectoryItemDto>();
  vi.mocked(apiService.updateExternalContact).mockRejectedValueOnce(new Error('Временная ошибка')).mockReturnValueOnce(pending.promise);
  const p = props(); render(<ContactEditorModal {...p} />);
  const input = screen.getByDisplayValue('Контакт 1'); fireEvent.change(input, { target: { value: 'Новый текст' } });
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); await screen.findByText('Временная ошибка');
  expect(screen.getByDisplayValue('Новый текст').matches(":disabled")).toBe(false); expect(p.onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  expect(apiService.updateExternalContact).toHaveBeenCalledTimes(2); expect(input.matches(":disabled")).toBe(true); expect(screen.getByRole('button', { name: 'Отмена' }).matches(":disabled")).toBe(false);
  await act(async () => pending.resolve(contact(1))); expect(p.onSaved).toHaveBeenCalledTimes(1);
 });
 it('contact editor current save: same-user token refresh retains draft and pending result', async () => {
  const session = documentCopyTestSession();
  try {
   const pending = deferred<ContactDirectoryItemDto>(); vi.mocked(apiService.updateExternalContact).mockReturnValueOnce(pending.promise);
   const p = props(); const view = render(<ContactEditorModal {...p} />);
   fireEvent.change(screen.getByDisplayValue('Контакт 1'), { target: { value: 'Сохранённый ввод' } });
   fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); session.refresh(); view.rerender(<ContactEditorModal {...p} />);
   expect(screen.getByDisplayValue('Сохранённый ввод').matches(":disabled")).toBe(true); await act(async () => pending.resolve(contact(1)));
   expect(p.onSaved).toHaveBeenCalledTimes(1); expect(p.onClose).toHaveBeenCalledTimes(1);
  } finally { session.restore(); }
 });
 it('contact editor ownership: denied save ignores a previous failure and dispatches no new request', async () => {
  const pending = deferred<ContactDirectoryItemDto>(); vi.mocked(apiService.updateExternalContact).mockReturnValueOnce(pending.promise);
  const p = props(); const view = render(<ContactEditorModal {...p} />); fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  view.rerender(<ContactEditorModal {...p} allowSave={false} />);
  await act(async () => pending.reject(new Error('Ошибка прежней формы')));
  expect(screen.queryByText('Ошибка прежней формы')).toBeNull(); expect(toasts.error).not.toHaveBeenCalled(); expect(p.onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /Сохранить/ }).matches(":disabled")).toBe(true); expect(screen.getByDisplayValue('Контакт 1').matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); expect(apiService.updateExternalContact).toHaveBeenCalledTimes(1);
 });
 it('contact editor catalogues: loading and denial preserve assigned IDs and draft until explicit retry', async () => {
  const p = props(); const item = { ...p.contact, legalEntityId: 301, responsibleUserId: 9 };
  const retry = vi.fn(); const view = render(<ContactEditorModal {...p} contact={item} canManageResponsible legalEntitiesLoading responsiblesLoading />);
  fireEvent.change(screen.getByDisplayValue('Контакт 1'), { target: { value: 'Мой черновик' } });
  expect((screen.getByTestId('contact-legal-entity-select') as HTMLSelectElement).value).toBe('301'); expect((screen.getByTestId('contact-responsible-select') as HTMLSelectElement).value).toBe('9');
  view.rerender(<ContactEditorModal {...p} contact={item} canManageResponsible legalEntitiesError="Доступ к организациям закрыт" responsiblesError="Доступ к сотрудникам закрыт" onRetryLegalEntities={retry} />);
  expect(screen.getByDisplayValue('Мой черновик')).toBeTruthy(); expect((screen.getByTestId('contact-legal-entity-select') as HTMLSelectElement).value).toBe('301');
  expect((screen.getByTestId('contact-responsible-select') as HTMLSelectElement).value).toBe('9'); expect(screen.getByTestId('contact-legal-entity-select').matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку организаций' })); expect(retry).toHaveBeenCalledTimes(1);
  expect(apiService.updateExternalContact).not.toHaveBeenCalled();
 });
 it('contact editor validation: a blank name never dispatches a write', () => {
  const p = props(); render(<ContactEditorModal {...p} mode="create-external" contact={null} />);
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ })); expect(screen.getByText('Укажите ФИО контакта')).toBeTruthy();
  expect(apiService.createExternalContact).not.toHaveBeenCalled();
 });
 it('contact editor held selection: saving ignores a previous select callback and retries the original type', async () => {
  const pending = deferred<ContactDirectoryItemDto>(); vi.mocked(apiService.updateExternalContact).mockReturnValueOnce(pending.promise);
  const p = props(); const view = render(<ContactEditorModal {...p} />);
  const type = view.container.querySelector('select')!;
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  fireEvent.change(type, { target: { value: 'Organization' } });
  await act(async () => pending.reject(new Error('Повторите сохранение')));
  expect(screen.getByDisplayValue('Контакт 1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
  expect(apiService.updateExternalContact).toHaveBeenLastCalledWith(1, expect.objectContaining({ contactType: 'Person' }));
 });
});
