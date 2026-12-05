import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService, type MenuUnreadRegisterDto, type MenuUnreadSection } from '../../services/api';
import { emitUserNotificationsChanged, USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';

interface Props {
  section: MenuUnreadSection;
  onClose: () => void;
  onOpenRecord: (section: MenuUnreadSection, id: number) => void;
}

type PageQuery = Partial<Pick<MenuUnreadRegisterDto, 'cutoff' | 'invoiceMode' | 'invoiceCreatedThrough'>> & { before?: number };
type Result =
  | { query: PageQuery; page: MenuUnreadRegisterDto }
  | { query: PageQuery; error: string };

const TITLES = { tasks: 'Новые задачи', invoices: 'Новые счета', messages: 'Непрочитанные сообщения' };

function describe(section: MenuUnreadSection, invoiceMode?: MenuUnreadRegisterDto['invoiceMode']) {
  switch (section) {
    case 'tasks':
      return 'Здесь доступны задачи с непрочитанным уведомлением о назначении вам. Чтобы уменьшить счётчик, откройте задачу или отметьте список прочитанным.';
    case 'invoices':
      return invoiceMode === 'unopened'
        ? 'Здесь доступны счета, которые вы ещё не открывали. Откройте карточку или отметьте список просмотренным.'
        : 'Учитываются счета, за которые вы отвечаете. Счёт исчезнет из списка после прочтения последнего уведомления о его создании. Открытие карточки само по себе счётчик не уменьшает.';
    case 'messages':
      return 'Здесь чаты с непрочитанными сообщениями. Счётчик показывает число сообщений, а в списке они сгруппированы по чатам.';
  }
}

export function MenuUnreadRegisterDialog({ section, onClose, onOpenRecord }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const readRequestRef = useRef<AbortController | null>(null);
  const onKeyDown = useModalFocusTrap(dialogRef, true, onClose, closeRef);
  const [queries, setQueries] = useState<PageQuery[]>([{}]);
  const [result, setResult] = useState<Result | null>(null);
  const [reading, setReading] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const query = queries[queries.length - 1];
  const current = result?.query === query ? result : null;
  const page = current && 'page' in current ? current.page : null;
  const invoicesViewed = section === 'invoices' && page?.invoiceMode === 'unopened';
  const readLabel = invoicesViewed ? 'Отметить всё просмотренным' : 'Отметить всё прочитанным';
  const title = TITLES[section];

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

  useEffect(() => {
    const closeOnPermissionChange = (event: Event) => {
      const reason = (event as CustomEvent<UserNotificationsChangedDetail>).detail?.reason;
      if (reason === 'role-permissions-changed' || reason === 'user-role-changed') onClose();
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, closeOnPermissionChange);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, closeOnPermissionChange);
  }, [onClose]);

  const markAll = async () => {
    if (!page || readRequestRef.current) return;
    const request = new AbortController();
    readRequestRef.current = request;
    setReading(true);
    setStatus(null);
    try {
      await apiService.readMenuUnreadRegister(section, page, request.signal);
      if (request.signal.aborted) return;
      emitUserNotificationsChanged({ source: 'inbox', reason: section === 'messages' ? 'chat-register-read' : 'menu-register-read' });
      setStatus({ type: 'success', text: invoicesViewed ? 'Счета отмечены просмотренными.' : 'Список отмечен прочитанным.' });
      setQueries([{}]);
    } catch {
      if (!request.signal.aborted) setStatus({ type: 'error', text: 'Не удалось отметить список. Обновите его и повторите действие.' });
    } finally {
      if (!request.signal.aborted) {
        readRequestRef.current = null;
        setReading(false);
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
    setQueries([{}]);
  };

  return createPortal(
    <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-900/40 p-3">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}
        className="flex max-h-[90dvh] w-full max-w-xl flex-col rounded-xl bg-white shadow-xl">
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
            <ul className="space-y-1.5">
              {page.items.map((item) => {
                const titleId = `menu-unread-${section}-${item.id}-title`;
                const statusId = `menu-unread-${section}-${item.id}-status`;
                return (
                  <li key={item.id}>
                    <button type="button" disabled={reading} onClick={() => onOpenRecord(section, item.id)}
                      aria-labelledby={titleId} aria-describedby={statusId}
                      className="flex w-full items-center justify-between gap-3 rounded-md bg-slate-100 px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-200 disabled:opacity-60">
                      <span id={titleId} className="min-w-0 break-words">{section === 'invoices' ? `Счёт №${item.title}` : item.title}</span>
                      <span id={statusId} className="shrink-0 text-xs text-slate-600">
                        {section === 'messages' ? `Непрочитанных: ${item.unreadCount}` : invoicesViewed ? 'Не просмотрен' : 'Не прочитано'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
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
          <button type="button" disabled={!page?.items.length || reading} onClick={() => void markAll()}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {reading ? 'Отмечаем…' : readLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
