import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService, type ContactDirectoryItemDto } from '../../services/api';
import { ContactMergeModal } from './ContactMergeModal';

const confirm = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../services/api', () => ({
  apiService: {
    getContacts: vi.fn(),
    previewContactMerge: vi.fn(),
    mergeContacts: vi.fn(),
  },
}));

function contact(id: number, sourceType: ContactDirectoryItemDto['sourceType']): ContactDirectoryItemDto {
  return {
    sourceType, sourceId: id, category: 'people', contactType: 'Person', roles: ['Client'],
    fullName: 'Манаева Мария Михайловна', phone: '89198106343', phones: ['89198106343'], emails: [],
    isActive: true, syncToPhonebook: true, hasFullProfile: sourceType !== 'external',
  };
}

describe('contact merge dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirm.mockResolvedValue(true);
  });

  it('shows the company match reason without exposing its identifier or starting a merge', async () => {
    const common = { contactType: 'Organization' as const, inn: '9900000120', phone: null, phones: [] };
    vi.mocked(apiService.getContacts).mockResolvedValue([
      { ...contact(1, 'legal'), ...common, fullName: 'Основная компания' },
      { ...contact(2, 'external'), ...common, fullName: 'Быстрая запись' },
    ]);
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);
    const suggestion = await screen.findByRole('button', { name: /2 записи · ИНН/ });
    expect(suggestion.textContent).not.toContain(common.inn);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('shows and previews the same direct pair in a chain and keeps the manual choice available', async () => {
    const a = { ...contact(1, 'client'), fullName: 'Альфа' };
    const b = { ...contact(2, 'client'), fullName: 'Бета', phone: null, phones: [], emails: ['bridge@example.org'] };
    const bridge = { ...contact(3, 'external'), fullName: 'Вега', emails: b.emails };
    vi.mocked(apiService.getContacts).mockResolvedValue([a, b, bridge]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 1, primaryName: a.fullName, duplicateName: bridge.fullName,
      phones: a.phones, emails: [],
    });
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);
    const suggestion = await screen.findByRole('button', { name: /3 записи · телефон 79198106343/ });
    expect(suggestion.textContent).toContain('Основная — Альфа · Дубль — Вега');
    expect(suggestion.textContent).not.toMatch(/Бета|bridge@example\.org/);
    expect(apiService.previewContactMerge).not.toHaveBeenCalled();
    fireEvent.click(suggestion);
    await screen.findByText(/Будет перенесено связей: 1/);
    expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'client', primarySourceId: 1, duplicateSourceType: 'external', duplicateSourceId: 3,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Основная карточка' }), { target: { value: 'client:2' } });
    await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenLastCalledWith({
      primarySourceType: 'client', primarySourceId: 2, duplicateSourceType: 'external', duplicateSourceId: 3,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(confirm).not.toHaveBeenCalled();
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('limits the INN reason to its own pair and does not archive anything after a declined confirmation', async () => {
    const common = { contactType: 'Organization' as const, inn: '9900000120' };
    const a = { ...contact(1, 'legal'), contactType: common.contactType, fullName: 'Альфа' };
    const main = { ...contact(3, 'legal'), ...common, fullName: 'Вега', phone: null, phones: [] };
    const bridge = { ...contact(2, 'external'), ...common, fullName: 'Бета' };
    vi.mocked(apiService.getContacts).mockResolvedValue([a, main, bridge]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 4, primaryName: main.fullName, duplicateName: bridge.fullName,
      phones: bridge.phones, emails: [],
    });
    confirm.mockResolvedValueOnce(false);
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);
    const suggestion = await screen.findByRole('button', { name: /3 записи · ИНН/ });
    expect(suggestion.textContent).toContain('Основная — Вега · Дубль — Бета');
    expect(suggestion.textContent).not.toMatch(/Альфа|телефон|9900000120/);
    fireEvent.click(suggestion);
    await screen.findByText(/Будет перенесено связей: 4/);
    expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'legal', primarySourceId: 3, duplicateSourceType: 'external', duplicateSourceId: 2,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Объединить и архивировать' })).toHaveProperty('disabled', false));
    expect(apiService.mergeContacts).not.toHaveBeenCalled();
  });

  it('requires a preview and explicit choice of the primary client before archiving the duplicate', async () => {
    vi.mocked(apiService.getContacts).mockResolvedValue([contact(1, 'client'), contact(2, 'client')]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 3,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['79198106343'], emails: [],
    });
    vi.mocked(apiService.mergeContacts).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 3,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['79198106343'], emails: [],
    });
    const onMerged = vi.fn();
    const onClose = vi.fn();
    render(<ContactMergeModal onMerged={onMerged} onClose={onClose} />);

    fireEvent.click(await screen.findByRole('button', { name: /2 записи/i }));
    await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'client', primarySourceId: 1,
      duplicateSourceType: 'client', duplicateSourceId: 2,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(await screen.findByText(/Будет перенесено связей: 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));

    await waitFor(() => expect(apiService.mergeContacts).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onMerged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('previews merging a quick duplicate into a full primary card', async () => {
    vi.mocked(apiService.getContacts).mockResolvedValue([contact(1, 'client'), contact(2, 'external')]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 2,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['89198106343'], emails: [],
    });
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: /2 записи/i }));

    await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'client', primarySourceId: 1,
      duplicateSourceType: 'external', duplicateSourceId: 2,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect((screen.getByRole('button', { name: 'Объединить и архивировать' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('suggests the full profile as primary when a quick contact comes first in the duplicate group', async () => {
    vi.mocked(apiService.getContacts).mockResolvedValue([contact(1, 'external'), contact(2, 'client')]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 1,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['79198106343'], emails: [],
    });
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: /2 записи/i }));

    await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'client', primarySourceId: 2,
      duplicateSourceType: 'external', duplicateSourceId: 1,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect((screen.getByRole('button', { name: 'Объединить и архивировать' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('allows a quick contact as primary and explains the replacement full profile', async () => {
    vi.mocked(apiService.getContacts).mockResolvedValue([contact(1, 'external'), contact(2, 'client')]);
    vi.mocked(apiService.previewContactMerge).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 4,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['89198106343'], emails: [],
    });
    vi.mocked(apiService.mergeContacts).mockResolvedValue({
      canMerge: true, conflicts: [], affectedLinks: 4,
      primaryName: 'Манаева Мария Михайловна', duplicateName: 'Манаева Мария Михайловна',
      phones: ['89198106343'], emails: [],
    });
    render(<ContactMergeModal onMerged={vi.fn()} onClose={vi.fn()} />);

    await screen.findByRole('button', { name: /2 записи/i });
    fireEvent.change(screen.getByRole('combobox', { name: 'Основная карточка' }), { target: { value: 'external:1' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Дубль в архив' }), { target: { value: 'client:2' } });

    await waitFor(() => expect(apiService.previewContactMerge).toHaveBeenCalledWith({
      primarySourceType: 'external', primarySourceId: 1,
      duplicateSourceType: 'client', duplicateSourceId: 2,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(await screen.findByText(/новую полную карточку и перенесёт на неё связи/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Объединить и архивировать' }));
    await waitFor(() => expect(apiService.mergeContacts).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('будет создана новая полная карточка'),
    }));
  });
});
