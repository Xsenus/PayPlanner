import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { CaseFinanceFilters } from '../../types';
import * as downloads from '../../utils/downloadBlob';
import { CaseFinanceControls } from './CaseFinanceControls';

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { session = documentCopyTestSession(); });
afterEach(() => {
  session.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ConfirmedFilters() {
  const [filters, setFilters] = useState<CaseFinanceFilters>({ dateField: 'paid', dateFrom: '2026-02-01' });
  return <CaseFinanceControls caseId={73} filters={filters} canExport onApply={next => setFilters(next ?? {})} onAccessChange={vi.fn()} />;
}

it('exports document dates after switching from paid payments and encodes the entire search term once', async () => {
  const download = vi.spyOn(downloads, 'downloadBlob').mockImplementation(() => undefined);
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('Акт;Договор', { headers: { 'Content-Type': 'text/csv' } }));
  vi.stubGlobal('fetch', fetch);
  render(<ConfirmedFilters />);
  const edit = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label, { selector: 'input, select' }), { target: { value } });
  edit('Раздел финансов', 'acts');
  const date = screen.getByLabelText<HTMLSelectElement>('Дата для отбора', { selector: 'select' });
  expect(date.disabled).toBe(true);
  expect(date.selectedOptions[0].textContent).toBe('Дата документа');
  edit('Поиск по финансам', '  Акт №7 + 8 & 9  ');
  edit('Сортировка по дате', 'asc');
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Экспорт CSV' });
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
  fireEvent.click(button);
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  const url = new URL(String(fetch.mock.calls[0][0]), window.location.href);
  expect(url.pathname).toMatch(/\/v2\/cases\/73\/finance\/export\.csv$/);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    dateFrom: '2026-02-01', dateField: 'document', section: 'acts', order: 'asc', search: 'Акт №7 + 8 & 9',
  });
  expect(download.mock.calls[0][1]).toBe('case-73-finance.csv');
});

it('rechecks permissions without downloading a CSV after the server withdraws access', async () => {
  const download = vi.spyOn(downloads, 'downloadBlob').mockImplementation(() => undefined);
  const refresh = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private', { status: 403 })));
  render(<CaseFinanceControls caseId={73} canExport onApply={vi.fn()} onAccessChange={refresh} />);
  fireEvent.click(screen.getByRole('button', { name: 'Экспорт CSV' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Экспорт недоступен');
  expect(refresh).toHaveBeenCalledOnce();
  expect(download).not.toHaveBeenCalled();
});
