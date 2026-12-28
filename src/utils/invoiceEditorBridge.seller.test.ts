import { afterEach, describe, expect, it } from 'vitest';
import { clearInvoiceEditorDraft, INVOICE_EDITOR_STORAGE_KEY, peekInvoiceEditorDraft, storeInvoiceEditorDraft } from './invoiceEditorBridge';

const key = (id: number) => `${INVOICE_EDITOR_STORAGE_KEY}.v2.${id}`;
function seed(draft: unknown) {
  localStorage.setItem(key(7), JSON.stringify({ ownerId: 7, draft }));
}

describe('invoice editor seller draft', () => {
  afterEach(() => {
    localStorage.removeItem(key(7));
    localStorage.removeItem(key(8));
    localStorage.removeItem(INVOICE_EDITOR_STORAGE_KEY);
  });

  it('keeps the selected company and branch across a nested-page draft roundtrip', () => {
    seed({ mode: 'create', presentation: 'page', form: { number: 'DRAFT-1', amount: '100' },
      lineItems: [{ id: 'row-1', name: 'Услуга', quantity: '1', price: '100' }], sellerSelection: { companyId: 41, branchId: 42 } });
    const restored = peekInvoiceEditorDraft(7)!;
    expect(restored.sellerSelection).toEqual({ companyId: 41, branchId: 42 });
    storeInvoiceEditorDraft(restored, 7);
    expect(peekInvoiceEditorDraft(7)).toEqual(restored);
    expect(restored.form.number).toBe('DRAFT-1');
    expect(restored.lineItems[0]).toMatchObject({ name: 'Услуга', price: '100' });
  });

  it('restores persisted source line identities without accepting invalid references or crossing owners', () => {
    seed({ mode: 'edit', form: {}, invoiceId: 27,
      lineItems: [71, -1, 2.5, '71', null, undefined, Number.MAX_SAFE_INTEGER + 1].map(sourceLineId => ({ sourceLineId })) });
    expect(peekInvoiceEditorDraft(8)).toBeNull();
    expect(peekInvoiceEditorDraft(7)?.lineItems.map(line => line.sourceLineId))
      .toEqual([71, undefined, undefined, undefined, null, undefined, undefined]);
  });

  it('does not restore an orphan branch or an unsafe company identifier', () => {
    seed({ mode: 'create', form: {}, sellerSelection: { companyId: Number.MAX_SAFE_INTEGER + 1, branchId: 42 } });
    expect(peekInvoiceEditorDraft(7)?.sellerSelection).toEqual({ companyId: null, branchId: null });
  });

  it.each(['create', 'edit'])('isolates A → B → A even for the same client and invoice in %s mode', mode => {
    const raw = { mode, invoiceId: mode === 'edit' ? 123 : null, form: { number: 'DRAFT-1', clientId: '45', description: 'Первый' } };
    const legacy = JSON.stringify(raw);
    localStorage.setItem(INVOICE_EDITOR_STORAGE_KEY, legacy);
    expect(peekInvoiceEditorDraft(7)).toBeNull();
    seed(raw);
    const first = peekInvoiceEditorDraft(7)!;
    storeInvoiceEditorDraft(first, 7);
    expect(peekInvoiceEditorDraft(8)).toBeNull();
    clearInvoiceEditorDraft(8);
    storeInvoiceEditorDraft({ ...first, form: { ...first.form, description: 'Второй' } }, 8);
    expect(peekInvoiceEditorDraft(7)?.form.description).toBe('Первый');
    expect(peekInvoiceEditorDraft(8)?.form.description).toBe('Второй');
    clearInvoiceEditorDraft(7);
    expect(peekInvoiceEditorDraft(7)).toBeNull();
    expect(peekInvoiceEditorDraft(8)?.form.description).toBe('Второй');
    expect(localStorage.getItem(INVOICE_EDITOR_STORAGE_KEY)).toBe(legacy);
  });

  it('refuses to access or clear a mismatched envelope or drafts without an owner', () => {
    const value = JSON.stringify({ ownerId: 8, draft: { mode: 'create', form: { number: 'Чужой' } } });
    localStorage.setItem(key(7), value);
    for (const id of [7, undefined, null, 0, -1]) {
      expect(peekInvoiceEditorDraft(id)).toBeNull();
      clearInvoiceEditorDraft(id);
    }
    expect(localStorage.getItem(key(7))).toBe(value);
  });
});
