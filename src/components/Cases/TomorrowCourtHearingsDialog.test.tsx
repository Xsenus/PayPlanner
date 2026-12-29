import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentCopyTestSession } from '../../test/documentCopySession';
import { TomorrowCourtHearingsDialog } from './TomorrowCourtHearingsDialog';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', () => ({ apiService: { getTomorrowCourtHearingsPage: read } }));
const auth = vi.hoisted(() => ({ id: 7, viewScope: 'all' }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: auth.id, role: { id: 4 } }, loading: false }) }));
vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => ({ cases: { canView: true, viewScope: auth.viewScope } }),
  useRolePermissionsLoaded: () => true,
}));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));

const hearing = {
  caseId: 24, caseTitle: 'Дело клиента', hearingAt: '2026-09-24T03:30:00Z', allDay: false,
  courtName: 'Районный суд', judgeName: 'Петрова', courtroom: '12',
  documentsPrepared: false, materialsReviewed: false, positionReviewed: false,
};
const single = { date: '2026-09-24', nextCursor: null, items: [hearing] };
const firstPage = { ...single, nextCursor: 'after-five', items: Array.from({ length: 5 }, (_, i) =>
  ({ ...hearing, caseId: i + 1, caseTitle: `Заседание ${i + 1}` })) };
const lastPage = { ...single, items: [{ ...hearing, caseId: 6, caseTitle: 'Шестое заседание' }] };
const marker = 'pp.court.tomorrow-hearings.7.2026-09-24';
const button = (name: string) => screen.getByRole('button', { name });

describe('TomorrowCourtHearingsDialog', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  const props = { userId: 7, enabled: true, onOpenCase: vi.fn(), onOpenCalendar: vi.fn(), onDone: vi.fn() };
  beforeEach(() => {
    vi.clearAllMocks();
    auth.id = 7;
    auth.viewScope = 'all';
    window.localStorage.clear();
    session = documentCopyTestSession();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-22T20:00:00Z'));
    read.mockReset().mockResolvedValue(single);
  });
  afterEach(() => { vi.useRealTimers(); session.restore(); });

  it('shows an accessible hearing and opens its case', async () => {
    auth.id = 3;
    const onOpenCase = vi.fn();
    render(<TomorrowCourtHearingsDialog userId={3} enabled onOpenCase={onOpenCase} onOpenCalendar={vi.fn()} />);

    expect(await screen.findByRole('dialog', { name: 'Заседания завтра' })).toBeTruthy();
    expect(screen.getByText('Дело клиента')).toBeTruthy();
    expect(screen.getByText(/Районный суд · Петрова · зал 12/)).toBeTruthy();
    expect(screen.getByText(/Контрольная задача.*не завершена/)).toBeTruthy();
    expect(screen.getByText(/Материалы не подтверждены/)).toBeTruthy();
    expect(screen.getByText(/Позиция по делу не проверена/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /К делу/ }));
    expect(onOpenCase).toHaveBeenCalledWith(24);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the completed task and checked materials as separate signals', async () => {
    auth.id = 3;
    read.mockResolvedValueOnce({ ...single, items: [{ ...hearing, documentsPrepared: true, materialsReviewed: true, positionReviewed: true }] });
    render(<TomorrowCourtHearingsDialog userId={3} enabled onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    expect(await screen.findByText('Контрольная задача подготовки завершена')).toBeTruthy();
    expect(screen.getByText('Материалы к этому заседанию проверены')).toBeTruthy();
    expect(screen.getByText('Позиция по делу проверена')).toBeTruthy();
    expect(screen.queryByText(/Материалы не подтверждены/)).toBeNull();
  });

  it('does not treat a closed task as proof that materials were checked', async () => {
    auth.id = 3;
    read.mockResolvedValueOnce({ ...single, items: [{ ...hearing, documentsPrepared: true }] });
    render(<TomorrowCourtHearingsDialog userId={3} enabled onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    expect(await screen.findByText('Контрольная задача подготовки завершена')).toBeTruthy();
    expect(screen.getByText('Материалы не подтверждены в чек-листе дела.')).toBeTruthy();
  });

  it('does not query without access or reopen after dismissal on the same date', async () => {
    auth.id = 3;
    const denied = render(<TomorrowCourtHearingsDialog userId={3} enabled={false} onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    expect(read).not.toHaveBeenCalled();
    denied.unmount();

    const first = render(<TomorrowCourtHearingsDialog userId={3} enabled onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Позже' }));
    first.unmount();

    render(<TomorrowCourtHearingsDialog userId={3} enabled onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('uses the court registry label when the task calendar is unavailable', async () => {
    auth.id = 4;
    const onOpenCalendar = vi.fn();
    render(<TomorrowCourtHearingsDialog userId={4} enabled calendarAvailable={false} onOpenCase={vi.fn()} onOpenCalendar={onOpenCalendar} />);
    fireEvent.click(await screen.findByRole('button', { name: 'К судебным делам' }));
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
  });

  it('releases the next startup reminder only after this one is handled or empty', async () => {
    auth.id = 5;
    const onDone = vi.fn();
    const first = render(<TomorrowCourtHearingsDialog userId={5} enabled onDone={onDone} onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    expect(await screen.findByRole('dialog', { name: 'Заседания завтра' })).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Позже' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    first.unmount();

    read.mockResolvedValueOnce({ ...single, items: [] });
    const noHearingsDone = vi.fn();
    auth.id = 6;
    render(<TomorrowCourtHearingsDialog userId={6} enabled onDone={noHearingsDone} onOpenCase={vi.fn()} onOpenCalendar={vi.fn()} />);
    await waitFor(() => expect(noHearingsDone).toHaveBeenCalledTimes(1));
  });

  it('CRT-05 visits 6+ hearings, rechecks the previous page and opens the sixth case once', async () => {
    read.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(lastPage)
      .mockResolvedValueOnce({ ...firstPage, items: firstPage.items.slice(1) }).mockResolvedValueOnce(lastPage);
    render(<TomorrowCourtHearingsDialog {...props} />);
    const next = await screen.findByRole('button', { name: 'Вперёд' });
    expect(screen.getAllByText(/^Заседание \d$/u)).toHaveLength(5);
    expect(button('Назад')).toHaveProperty('disabled', true);
    act(() => { fireEvent.click(next); fireEvent.click(next); });
    expect(await screen.findByText('Шестое заседание')).toBeTruthy();
    expect(screen.queryByText('Заседание 1')).toBeNull();
    expect(button('Вперёд')).toHaveProperty('disabled', true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith({ cursor: 'after-five', signal: expect.any(AbortSignal) });
    fireEvent.click(button('Назад'));
    expect(await screen.findByText('Заседание 2')).toBeTruthy();
    expect(screen.queryByText('Заседание 1')).toBeNull();
    expect(read.mock.calls[2][0].cursor).toBeUndefined();
    expect(props.onDone).not.toHaveBeenCalled();
    expect(localStorage.getItem(marker)).toBeNull();
    fireEvent.click(button('Вперёд'));
    await screen.findByText('Шестое заседание');
    fireEvent.click(button('К делу'));
    expect(props.onOpenCase).toHaveBeenCalledWith(6);
    expect(props.onDone).toHaveBeenCalledOnce();
    expect(localStorage.getItem(marker)).toBe('seen');
  });

  it('CRT-05 does not suppress remaining hearings after opening the calendar from the first page', async () => {
    read.mockResolvedValue(firstPage);
    const view = render(<TomorrowCourtHearingsDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'В календарь дел' }));
    expect(props.onOpenCalendar).toHaveBeenCalledOnce();
    expect(props.onDone).toHaveBeenCalledOnce();
    expect(localStorage.getItem(marker)).toBeNull();
    view.unmount();
    render(<TomorrowCourtHearingsDialog {...props} />);
    expect(await screen.findByText('Заседание 1')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('CRT-05 clears old rows on a network error and retries only the requested page', async () => {
    read.mockResolvedValueOnce(firstPage).mockRejectedValueOnce(new Error('HTTP 500 - private details')).mockResolvedValueOnce(lastPage);
    render(<TomorrowCourtHearingsDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Заседание 1|private details/u)).toBeNull();
    expect(screen.queryByRole('button', { name: 'К делу' })).toBeNull();
    expect(props.onDone).not.toHaveBeenCalled();
    const retry = button('Повторить');
    act(() => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(await screen.findByText('Шестое заседание')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][0].cursor).toBe('after-five');
  });

  it.each([401, 403])('CRT-05 closes without marking the date after HTTP %i on a later page', async status => {
    read.mockResolvedValueOnce(firstPage).mockRejectedValueOnce({ status });
    render(<TomorrowCourtHearingsDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(marker)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('CRT-05 releases the next reminder when the initial request fails', async () => {
    read.mockRejectedValueOnce(new Error('HTTP 503 - private details'));
    render(<TomorrowCourtHearingsDialog {...props} />);
    await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(marker)).toBeNull();
  });

  it('CRT-05 refuses case navigation after the same user signs in again', async () => {
    render(<TomorrowCourtHearingsDialog {...props} />);
    const open = await screen.findByRole('button', { name: 'К делу' });
    session.replace();
    fireEvent.click(open);
    expect(props.onOpenCase).not.toHaveBeenCalled();
    expect(props.onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(marker)).toBeNull();
  });

  it('CRT-05 never loads another profile’s hearings during an account change', async () => {
    render(<TomorrowCourtHearingsDialog {...props} userId={8} />);
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['close', 'revoke', 'user', 'session', 'scope'])('CRT-05 rejects late rows after %s', async boundary => {
    let resolve!: (page: typeof lastPage) => void;
    read.mockResolvedValueOnce(firstPage).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const view = render(<TomorrowCourtHearingsDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    expect(screen.queryByText('Заседание 1')).toBeNull();
    const signal = read.mock.calls[1][0].signal as AbortSignal;
    if (boundary === 'close') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    if (boundary === 'revoke') view.rerender(<TomorrowCourtHearingsDialog {...props} enabled={false} />);
    if (boundary === 'user' || boundary === 'scope') {
      if (boundary === 'user') auth.id = 8;
      else auth.viewScope = 'own';
      view.rerender(<TomorrowCourtHearingsDialog {...props} userId={auth.id} />);
    }
    if (boundary === 'session') session.replace();
    else expect(signal.aborted).toBe(true);
    await act(async () => { resolve(lastPage); });
    expect(screen.queryByText('Шестое заседание')).toBeNull();
    expect(localStorage.getItem(marker)).toBeNull();
    expect(props.onDone).toHaveBeenCalledTimes(boundary === 'close' ? 1 : 0);
    if (boundary === 'user' || boundary === 'scope') expect(screen.getByText('Дело клиента')).toBeTruthy();
    else expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('CRT-05 starts over on a different server date without mixing the pages', async () => {
    const tomorrow = { ...lastPage, date: '2026-09-25', items: [{ ...lastPage.items[0], hearingAt: '2026-09-25T03:30:00Z' }] };
    read.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(tomorrow).mockResolvedValueOnce(tomorrow);
    render(<TomorrowCourtHearingsDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'С начала' }));
    expect(read.mock.calls[2][0].cursor).toBeUndefined();
    expect(await screen.findByText('Шестое заседание')).toBeTruthy();
    fireEvent.click(button('Позже'));
    expect(localStorage.getItem(marker)).toBeNull();
    expect(localStorage.getItem('pp.court.tomorrow-hearings.7.2026-09-25')).toBe('seen');
  });
});
