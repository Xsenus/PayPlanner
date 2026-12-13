import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService, type MenuUnreadRegisterDto, type MenuUnreadSection } from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import { emitUserNotificationsChanged, USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { MenuUnreadRecordPreview } from './MenuUnreadRecordPreview';

interface Props {
  section: MenuUnreadSection;
  position?: MenuUnreadRegisterPosition;
  onClose: () => void;
  onOpenRecord: (section: MenuUnreadSection, id: number, position?: MenuUnreadRegisterPosition) => void;
}

type PageQuery = Partial<Pick<MenuUnreadRegisterDto, 'cutoff' | 'invoiceMode' | 'invoiceCreatedThrough'>> & { before?: number };
export type MenuUnreadRegisterPosition = { queries: PageQuery[]; selectedId: number; scrollTop: number };

type Result =
  | { query: PageQuery; page: MenuUnreadRegisterDto }
  | { query: PageQuery; error: string };

const TITLES = { tasks: 'Новые задачи', invoices: 'Новые счета', messages: 'Непрочитанные сообщения' };

function describe(section: MenuUnreadSection, invoiceMode?: MenuUnreadRegisterDto['invoiceMode']) {
  switch (section) {
    case 'tasks':
      return 'Здесь собраны новые назначения. Откройте карточку или нажмите «Прочитано» в предпросмотре, чтобы убрать из списка только выбранную задачу.';
    case 'invoices':
      return invoiceMode === 'unopened'
        ? 'Здесь доступны счета, которые вы ещё не открывали. Откройте карточку или отметьте список просмотренным.'
        : 'Учитываются счета, за которые вы отвечаете. Счёт исчезнет из списка после прочтения последнего уведомления о его создании. Открытие карточки само по себе счётчик не уменьшает.';
    case 'messages':
      return 'Здесь чаты с непрочитанными сообщениями. Счётчик показывает число сообщений, а в списке они сгруппированы по чатам.';
  }
}

export function MenuUnreadRegisterDialog({ section, position, onClose, onOpenRecord }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const itemsRef = useRef<HTMLUListElement>(null);
  const positionRestored = useRef(false);
  const readRequestRef = useRef<AbortController | null>(null);
  const onKeyDown = useModalFocusTrap(dialogRef, true, onClose, closeRef);
  const [queries, setQueries] = useState<PageQuery[]>(() => position?.queries ?? [{}]);
  const [selectedId, setSelectedId] = useState<number | null>(() => position?.selectedId ?? null);
  const [result, setResult] = useState<Result | null>(null);
  const [readMode, setReadMode] = useState<'task' | 'all' | null>(null);
  const reading = readMode !== null;
  const [status, setStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const query = queries[queries.length - 1];
  const current = result?.query === query ? result : null;
  const page = current && 'page' in current ? current.page : null;
  const invoicesViewed = section === 'invoices' && page?.invoiceMode === 'unopened';
  const readLabel = invoicesViewed ? 'Отметить всё просмотренным' : 'Отметить всё прочитанным';
  const title = TITLES[section];
  const hasPreview = section !== 'messages';
  const selected = hasPreview ? page?.items.find((item) => item.id === selectedId) ?? page?.items[0] : undefined;

  useEffect(() => {
    const request = new AbortController();
    apiService.getMenuUnreadRegister(section, query, request.signal)
      .then((next) => { if (!request.signal.aborted) setResult({ query, page: next }); })
      .catch(() => {
        if (!request.signal.aborted) setResult({ query, error: 'Не удалось загрузить список. Обновите его.' });
      });
    return () => request.abort();
  }, [section, query]);

  useEffect(() => () => readRequestRef.current?.abort(), []);

  useLayoutEffect(() => {
    if (!position || !page || positionRestored.current) return;
    positionRestored.current = true;
    if (itemsRef.current && selected?.id === position.selectedId) {
      itemsRef.current.scrollTop = position.scrollTop;
    }
  }, [page, position, selected?.id]);

  useEffect(() => {
    // A read acknowledgement from the full card may complete after the register reopens.
    const refreshAfterCardRead = (event: Event) => {
      const reason = (event as CustomEvent<UserNotificationsChangedDetail>).detail?.reason;
      if ((section === 'tasks' && reason === 'task-assignment-viewed')
        || (section === 'invoices' && reason === 'invoice-viewed')) {
        setQueries((currentQueries) => [...currentQueries.slice(0, -1), { ...currentQueries[currentQueries.length - 1] }]);
      }
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refreshAfterCardRead);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, refreshAfterCardRead);
  }, [section]);

  const markRead = async (mode: 'task' | 'all') => {
    if (!page || readRequestRef.current) return;
    const request = new AbortController();
    const owner = captureAuthSessionIdentity();
    readRequestRef.current = request;
    setReadMode(mode);
    setStatus(null);
    try {
      if (mode === 'task') {
        if (section !== 'tasks' || !selected) return;
        const { updatedCount } = await apiService.markTaskAssignmentRead(selected.id);
        if (!isAuthSessionIdentityCurrent(owner)) return;
        // Refresh the badge even if the user closed the dialog before the acknowledgement.
        emitUserNotificationsChanged({ source: 'inbox', reason: 'task-assignment-viewed', taskJournalItemId: selected.id });
        if (request.signal.aborted) return;
        const index = page.items.indexOf(selected);
        setSelectedId(page.items[index + 1]?.id ?? page.items[index - 1]?.id ?? null);
        setStatus({ type: 'success', text: updatedCount > 0
          ? 'Уведомление о назначении отмечено прочитанным.'
          : 'Новых уведомлений о назначении этой задачи больше нет.' });
        return;
      }
      await apiService.readMenuUnreadRegister(section, page, request.signal);
      if (request.signal.aborted) return;
      emitUserNotificationsChanged({ source: 'inbox', reason: section === 'messages' ? 'chat-register-read' : 'menu-register-read' });
      setStatus({ type: 'success', text: invoicesViewed ? 'Счета отмечены просмотренными.' : 'Список отмечен прочитанным.' });
      setSelectedId(null);
      setQueries([{}]);
    } catch {
      if (!request.signal.aborted && isAuthSessionIdentityCurrent(owner)) setStatus({ type: 'error', text: mode === 'task'
        ? 'Не удалось отметить задачу прочитанной. Повторите действие или обновите список.'
        : 'Не удалось отметить список. Обновите его и повторите действие.' });
    } finally {
      if (!request.signal.aborted) {
        readRequestRef.current = null;
        setReadMode(null);
      }
    }
  };

  const nextPage = () => {
    const nextBefore = page?.nextBefore;
    if (!page || !nextBefore) return;
    setQueries((currentQueries) => {
      const snapshot = {
        cutoff: page.cutoff,
        invoiceMode: page.invoiceMode,
        invoiceCreatedThrough: page.invoiceCreatedThrough,
      };
      const previous = currentQueries.slice(0, -1);
      return [...previous, { ...currentQueries[currentQueries.length - 1], ...snapshot }, { ...snapshot, before: nextBefore }];
    });
  };

  const reload = () => {
    setStatus(null);
    setSelectedId(null);
    setQueries([{}]);
  };

  const openSelected = () => {
    if (!selected || !page) return;
    const snapshot = {
      cutoff: page.cutoff,
      invoiceMode: page.invoiceMode,
      invoiceCreatedThrough: page.invoiceCreatedThrough,
    };
    onOpenRecord(section, selected.id, {
      queries: queries.map((entry) => ({ ...entry, ...snapshot })),
      selectedId: selected.id,
      scrollTop: itemsRef.current?.scrollTop ?? 0,
    });
  };

  return createPortal(
    <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-900/40 p-3">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}
        className={`flex max-h-[90dvh] w-full flex-col rounded-xl bg-white shadow-xl ${hasPreview ? 'max-w-5xl' : 'max-w-xl'}`}>
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            {section !== 'invoices' || page ? <p className="mt-1 text-sm text-slate-600">{describe(section, page?.invoiceMode)}</p> : null}
            {section !== 'messages' && page?.items.length ? (
              <p className="mt-1 text-xs text-slate-600">Кнопка «{readLabel}» действует на все страницы этого списка.</p>
            ) : null}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Закрыть список"
            className="shrink-0 rounded p-1 text-slate-600 hover:bg-slate-100">
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-20 overflow-y-auto p-3">
          {!current ? <p role="status" className="text-sm text-slate-600">Загрузка…</p> : null}
          {current && 'error' in current ? <p role="alert" className="text-sm text-rose-700">{current.error}</p> : null}
          {status ? <p role={status.type === 'error' ? 'alert' : 'status'}
            className={`mb-2 text-sm ${status.type === 'error' ? 'text-rose-700' : 'text-emerald-700'}`}>{status.text}</p> : null}
          {page && page.items.length === 0 ? <p className="text-sm text-slate-600">В этом списке больше ничего нет.</p> : null}
          {page && page.items.length > 0 ? (
            <div className={hasPreview ? 'grid items-start gap-3 md:grid-cols-2' : undefined}>
              <ul ref={itemsRef} aria-label={title} className={hasPreview ? 'max-h-[30dvh] space-y-1.5 overflow-y-auto md:max-h-[54dvh]' : 'space-y-1.5'}>
                {page.items.map((item) => {
                  const titleId = `menu-unread-${section}-${item.id}-title`;
                  const statusId = `menu-unread-${section}-${item.id}-status`;
                  const isSelected = selected?.id === item.id;
                  return (
                    <li key={item.id}>
                      <button type="button" disabled={reading}
                        onClick={() => { setStatus(null); if (hasPreview) setSelectedId(item.id); else onOpenRecord(section, item.id); }}
                        aria-labelledby={titleId} aria-describedby={statusId} aria-pressed={hasPreview ? isSelected : undefined}
                        className={`flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm text-slate-800 disabled:opacity-60 ${isSelected
                          ? 'border-slate-400 bg-slate-200'
                          : 'border-transparent bg-slate-100 hover:bg-slate-200'}`}>
                        <span id={titleId} className="min-w-0 break-words">{section === 'invoices' ? `Счёт №${item.title}` : item.title}</span>
                        <span id={statusId} className="shrink-0 text-xs text-slate-600">
                          {section === 'messages' ? `Непрочитанных: ${item.unreadCount}` : invoicesViewed ? 'Не просмотрен' : 'Не прочитано'}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {section !== 'messages' && selected ? (
                <MenuUnreadRecordPreview key={selected.id} section={section} id={selected.id} onOpen={openSelected} disabled={reading}
                  onMarkRead={section === 'tasks' ? () => void markRead('task') : undefined} markingRead={readMode === 'task'} />
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 p-3">
          <div className="flex gap-2">
            {queries.length > 1 ? <button type="button" disabled={reading} onClick={() => setQueries((currentQueries) => currentQueries.slice(0, -1))}
              className="rounded px-2 py-1 text-sm text-blue-800 hover:bg-slate-100">Назад</button> : null}
            {page?.nextBefore ? <button type="button" disabled={reading} onClick={nextPage}
              className="rounded px-2 py-1 text-sm text-blue-800 hover:bg-slate-100">Дальше</button> : null}
            <button type="button" disabled={reading} onClick={reload} className="rounded px-2 py-1 text-sm text-blue-800 hover:bg-slate-100">
              Обновить
            </button>
          </div>
          <button type="button" disabled={!page?.items.length || reading} onClick={() => void markRead('all')}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {readMode === 'all' ? 'Отмечаем…' : readLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
