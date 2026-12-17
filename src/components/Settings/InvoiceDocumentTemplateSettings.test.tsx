import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvoiceDocumentTemplateSettings } from './InvoiceDocumentTemplateSettings';

const mocks = vi.hoisted(() => ({
  read: vi.fn(), save: vi.fn(), confirm: vi.fn(), toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../../services/api', () => ({
  apiService: { getInvoiceDocumentTemplateSettings: mocks.read, updateInvoiceDocumentTemplateSettings: mocks.save },
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('./DocumentTemplateHistoryPanel', () => ({ DocumentTemplateHistoryPanel: () => null }));

const offer = (text: string) => '<html><body><div class="offer-clause">5.1. ' + text + '</div><div>5.2. Сохранить</div></body></html>';
const setup = async (html: string, printNotForAccountingMark?: boolean) => {
  const settings = {
    activeTemplateKey: 'invoice-offer', printWithSignatureAndSealByDefault: false,
    printNotForAccountingMark,
    templates: [{ key: 'invoice-offer', name: 'Счет-оферта', html }], tokens: [], defaultTemplateHtml: '',
  };
  mocks.read.mockResolvedValue(settings);
  mocks.save.mockImplementation(async data => ({ ...settings, ...data }));
  render(<InvoiceDocumentTemplateSettings />);
  return screen.findByRole('checkbox', { name: /брать «Без НДС»/u });
};
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  return mocks.save.mock.calls[0][0];
};

describe('invoice print preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
  });

  it.each([undefined, true])('previews and saves the internal mark without rewriting the template (initial %s)', async initial => {
    const html = '<html><body>Свой текст {{invoice.notForAccountingHtml}}</body></html>';
    await setup(html, initial);
    const flag = screen.getByRole('checkbox', { name: /Печатать пометку «Счет не для бухгалтерии»/u }) as HTMLInputElement;
    const preview = () => screen.getByTitle('Превью шаблона Счет-оферта').getAttribute('srcdoc');
    expect(flag.checked).toBe(Boolean(initial));
    expect(preview()?.includes('Счет не для бухгалтерии')).toBe(Boolean(initial));
    fireEvent.click(flag);
    expect(preview()?.includes('Счет не для бухгалтерии')).toBe(!initial);
    const saved = await save();
    expect(saved.printNotForAccountingMark).toBe(!initial);
    expect(saved.templates[0].html).toBe(html);
  });

  it('opts into seller-based VAT and converts only the selected clause after confirmation', async () => {
    const flag = await setup(offer('Прежний текст'));
    expect((flag as HTMLInputElement).checked).toBe(false);
    fireEvent.click(flag);
    fireEvent.click(screen.getByRole('button', { name: 'Заменить пункт данными счёта' }));
    expect(mocks.save).not.toHaveBeenCalled();
    const saved = await save();
    expect(saved.useSellerVatWhenUnspecified).toBe(true);
    expect(saved.templates[0].html).toBe(offer('{{invoice.offerVatClause}}'));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });

  it('encodes plain text and allows only the VAT placeholder from the clause field', async () => {
    await setup(offer('{{invoice.offerVatClause}}'));
    const input = screen.getByLabelText('Пункт 5.1 оферты об НДС') as HTMLInputElement;
    expect(input.value).toBe('{НДС}');
    const value = '<b> & {{seller.inn}} {{invoice.offerVatClause}} {НДС}';
    fireEvent.change(input, { target: { value } });
    expect(screen.getByLabelText('Пункт 5.1 оферты об НДС')).toBe(input);
    expect(input.value).toBe(value);
    expect((await save()).templates[0].html).toBe(offer('&lt;b&gt; &amp; &#123;&#123;seller.inn&#125;&#125; &#123;&#123;invoice.offerVatClause&#125;&#125; {{invoice.offerVatClause}}'));
  });

  it('keeps a custom HTML clause intact when changing only the global preference', async () => {
    const html = offer('<strong>Согласованный текст</strong>');
    fireEvent.click(await setup(html));
    expect(screen.queryByLabelText('Пункт 5.1 оферты об НДС')).toBeNull();
    expect((await save()).templates[0].html).toBe(html);
  });

  it('does not save a blank clause', async () => {
    await setup(offer('Условия'));
    fireEvent.change(screen.getByLabelText('Пункт 5.1 оферты об НДС'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText(/Заполните пункт 5.1/u)).toBeTruthy();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
