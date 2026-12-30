import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService, type InvoiceDocumentTemplateSettingsDto } from '../../services/api';
import { ActDocumentTemplateSettings } from './ActDocumentTemplateSettings';

const confirmMock = vi.fn();
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: confirmMock }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
let restore: (settings: InvoiceDocumentTemplateSettingsDto) => void;
vi.mock('./DocumentTemplateHistoryPanel', () => ({
  DocumentTemplateHistoryPanel: ({ onRestored }: { onRestored: typeof restore }) => {
    restore = onRestored;
    return <div>История акта</div>;
  },
}));
vi.mock('../../services/api', () => ({
  apiService: {
    getActDocumentTemplateSettings: vi.fn(),
    updateActDocumentTemplateSettings: vi.fn(),
  },
}));

const fixture = {
  activeTemplateKey: 'act-standard',
  printWithSignatureAndSealByDefault: false,
  defaultTemplateHtml: '<html><body>{{act.number}}</body></html>',
  tokens: [{ key: 'act.number', category: 'Акт', description: 'Номер акта', isRepeating: false }],
  templates: [{ key: 'act-standard', name: 'Стандартный акт', description: 'Основной шаблон', html: '<html><body>{{act.number}}</body></html>' }],
};

describe('ActDocumentTemplateSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockResolvedValue(true);
    vi.mocked(apiService.getActDocumentTemplateSettings).mockReset().mockResolvedValue(fixture);
    vi.mocked(apiService.updateActDocumentTemplateSettings).mockImplementation(async (payload) => ({ ...fixture, ...payload }));
  });

  it('distinguishes a pending catalogue from a confirmed empty catalogue', async () => {
    let resolveRead!: (value: typeof fixture) => void;
    vi.mocked(apiService.getActDocumentTemplateSettings).mockReturnValueOnce(
      new Promise(resolve => { resolveRead = resolve; }),
    );
    render(<ActDocumentTemplateSettings />);
    expect(screen.getByText('Загрузка шаблона акта...')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await act(async () => { resolveRead({ ...fixture, activeTemplateKey: '', templates: [] }); });
    expect(await screen.findByText('Шаблоны акта не найдены.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Повторить загрузку шаблонов акта' })).toBeNull();
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it('does not report a missing catalogue after a failed read and recovers on explicit retry', async () => {
    let resolveRetry!: (value: typeof fixture) => void;
    vi.mocked(apiService.getActDocumentTemplateSettings)
      .mockRejectedValueOnce(new Error('Чтение списка недоступно.'))
      .mockReturnValueOnce(new Promise(resolve => { resolveRetry = resolve; }));
    render(<ActDocumentTemplateSettings />);
    expect(await screen.findByText('Печатный шаблон акта')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Чтение списка недоступно.');
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку шаблонов акта' }));
    expect(screen.getByText('Загрузка шаблона акта...')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(2);
    await act(async () => { resolveRetry(fixture); });
    expect(await screen.findByTitle('Предпросмотр шаблона акта')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(2);
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it('keeps the failed read unconfirmed across retries until an empty catalogue is returned', async () => {
    vi.mocked(apiService.getActDocumentTemplateSettings)
      .mockRejectedValueOnce(new Error('Первая попытка недоступна.'))
      .mockRejectedValueOnce(new Error('Вторая попытка недоступна.'))
      .mockResolvedValueOnce({ ...fixture, activeTemplateKey: '', templates: [] });
    render(<ActDocumentTemplateSettings />);
    expect(await screen.findByText('Печатный шаблон акта')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Первая попытка недоступна.');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку шаблонов акта' }));
    expect(await screen.findByText('Вторая попытка недоступна.')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку шаблонов акта' }));
    expect(await screen.findByText('Шаблоны акта не найдены.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(3);
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it('does not treat a missing catalogue response as a confirmed empty list', async () => {
    vi.mocked(apiService.getActDocumentTemplateSettings).mockResolvedValueOnce(null as unknown as typeof fixture);
    render(<ActDocumentTemplateSettings />);
    expect(await screen.findByText('Печатный шаблон акта')).toBeTruthy();
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Не удалось подтвердить список шаблонов акта.');
    expect(screen.getByRole('button', { name: 'Повторить загрузку шаблонов акта' })).toBeTruthy();
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['null template', { templates: [null] }],
    ['invalid HTML', { templates: [{ ...fixture.templates[0], html: {} }] }],
    ['missing template key', { templates: [{ ...fixture.templates[0], key: '' }] }],
    ['late invalid option', { templates: [...fixture.templates, null] }],
    ['invalid token', { tokens: [null] }],
    ['invalid token description', { tokens: [{ ...fixture.tokens[0], description: {} }] }],
  ] as const)('rejects %s and retries without saving', async (_, fields) => {
    vi.mocked(apiService.getActDocumentTemplateSettings).mockResolvedValueOnce(
      { ...fixture, ...fields } as unknown as typeof fixture,
    );
    render(<ActDocumentTemplateSettings />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подтвердить');
    expect(screen.queryByText('Шаблоны акта не найдены.')).toBeNull();
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(save).toHaveProperty('disabled', true);
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку шаблонов акта' }));
    expect(await screen.findByTitle('Предпросмотр шаблона акта')).toBeTruthy();
    expect(apiService.getActDocumentTemplateSettings).toHaveBeenCalledTimes(2);
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it('keeps the local draft without resubmitting after an unconfirmed save response', async () => {
    vi.mocked(apiService.updateActDocumentTemplateSettings).mockResolvedValueOnce(
      { ...fixture, templates: [null] } as unknown as typeof fixture,
    );
    render(<ActDocumentTemplateSettings />);
    const editor = await screen.findByDisplayValue(fixture.templates[0].html);
    const draft = '<html><body>Акт {{act.number}}</body></html>';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText(/Не удалось подтвердить сохранение/u)).toBeTruthy();
    expect(screen.getByDisplayValue(draft)).toBe(editor);
    expect(apiService.updateActDocumentTemplateSettings).toHaveBeenCalledOnce();
  });

  it('lets history report an invalid restore response without replacing the editor', async () => {
    render(<ActDocumentTemplateSettings />);
    const editor = await screen.findByDisplayValue(fixture.templates[0].html);
    const malformed = { ...fixture, tokens: [null] } as unknown as InvoiceDocumentTemplateSettingsDto;
    expect(() => restore(malformed)).toThrow('Не удалось подтвердить восстановление');
    expect(screen.getByDisplayValue(fixture.templates[0].html)).toBe(editor);
    const html = '<html><body>Восстановлено {{act.number}}</body></html>';
    await act(async () => restore({ ...fixture, templates: [{ ...fixture.templates[0], html }] }));
    expect(screen.getByDisplayValue(html)).toBe(editor);
    expect(apiService.updateActDocumentTemplateSettings).not.toHaveBeenCalled();
  });

  it('loads, previews and saves the act template', async () => {
    render(<ActDocumentTemplateSettings />);
    expect(await screen.findByText('Печатный шаблон акта')).toBeTruthy();
    expect(screen.getByTitle('Предпросмотр шаблона акта')).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue('<html><body>{{act.number}}</body></html>'), {
      target: { value: '<html><body>Акт {{act.number}}</body></html>' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiService.updateActDocumentTemplateSettings).toHaveBeenCalledWith({
      activeTemplateKey: 'act-standard',
      printWithSignatureAndSealByDefault: false,
      includeWorkOrderReference: false,
      templates: [{ key: 'act-standard', name: 'Стандартный акт', description: 'Основной шаблон', html: '<html><body>Акт {{act.number}}</body></html>' }],
    }));
  });

  it('adds a work order reference only after opt-in and preserves the template', async () => {
    render(<ActDocumentTemplateSettings />);
    const option = await screen.findByRole('checkbox', { name: /номер заказ-наряда в комментарий нового акта/ });
    expect(option).toHaveProperty('checked', false);
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiService.updateActDocumentTemplateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ includeWorkOrderReference: true, templates: fixture.templates }),
    ));
  });
});
