import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, ArchiveRestore, EyeOff, MessageSquareDot, MoreHorizontal,
  Search, SquarePen, UsersRound, X,
} from 'lucide-react';
import type { InternalChatPerson, InternalChatThread } from '../../services/internalChatApi';
import { ThreadAvatar } from './ChatAvatars';

type Scope = 'all' | InternalChatThread['kind'] | 'archive';
type PersonalState = 'visible' | 'hidden' | 'archived';

interface MessengerThreadListProps {
  threads: InternalChatThread[];
  people: InternalChatPerson[];
  currentUserId: number;
  activeId: number | null;
  loading: boolean;
  loadFailed: boolean;
  accessDenied?: boolean;
  onRetry: () => void;
  onSelect: (id: number) => void;
  onCreate: (kind: 'channel' | 'direct') => void;
  onPersonalState: (id: number, state: PersonalState) => Promise<void>;
}

const scopes = [
  { key: 'all', label: 'Все' }, { key: 'direct', label: 'Личные' },
  { key: 'channel', label: 'Команды' }, { key: 'task', label: 'Задачи' },
  { key: 'archive', label: 'Архив' },
] as const;

const timeFormat = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' });
const timestampFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' });

function LastMessageTime({ value, today, yesterday }: { value: string; today: string; yesterday: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const day = date.toDateString();
  return (
    <time dateTime={value} title={timestampFormat.format(date)} className="shrink-0 text-[11px] tabular-nums text-slate-500">
      {day === today ? timeFormat.format(date) : day === yesterday ? 'Вчера' : dateFormat.format(date)}
    </time>
  );
}

function normalize(text: string) {
  return text.trim().normalize('NFC').toLowerCase().replaceAll('ё', 'е');
}

export function MessengerThreadList({
  threads, people, currentUserId, activeId, loading, loadFailed, accessDenied, onRetry, onSelect, onCreate, onPersonalState,
}: MessengerThreadListProps) {
  const [filter, setFilter] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [threadActionsFor, setThreadActionsFor] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const peopleById = useMemo(() => new Map(people.map(person => [person.id, person])), [people]);
  const query = normalize(filter);
  const unread = useMemo(() => {
    const totals: Record<Scope, number> = { all: 0, direct: 0, channel: 0, task: 0, archive: 0 };
    for (const thread of threads) {
      if (thread.isArchived) totals.archive += thread.unreadCount;
      else {
        totals.all += thread.unreadCount;
        totals[thread.kind] += thread.unreadCount;
      }
    }
    return totals;
  }, [threads]);
  const filtered = useMemo(() => {
    const matches = new Set(query ? people.filter(person => normalize(person.name).includes(query)).map(person => person.id) : []);
    return threads.filter(thread =>
      (scope === 'archive' ? thread.isArchived : !thread.isArchived && (scope === 'all' || thread.kind === scope))
      && (!unreadOnly || thread.unreadCount > 0)
      && (!query || normalize(thread.name).includes(query) || thread.memberUserIds?.some(id => matches.has(id))));
  }, [people, query, scope, threads, unreadOnly]);
  const now = new Date();
  const today = now.toDateString();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();

  useEffect(() => {
    actionsRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [threadActionsFor]);

  const changePersonalState = (id: number, state: PersonalState) => {
    setThreadActionsFor(null);
    void onPersonalState(id, state);
  };

  return (
    <aside aria-label="Список чатов"
      className={`${activeId !== null ? 'hidden lg:flex' : 'flex'} min-h-0 w-full shrink-0 flex-col border-r border-slate-100 bg-white lg:w-[var(--messenger-sidebar-width)]`}>
      <div className="flex items-center gap-1 px-3 pt-3">
        <h1 className="min-w-0 flex-1 truncate font-semibold text-slate-900">Мессенджер</h1>
        <button type="button" onClick={() => onCreate('direct')} aria-label="Написать сотруднику" title="Написать сотруднику"
          className="rounded-lg p-2 text-blue-800 hover:bg-blue-50">
          <SquarePen className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => onCreate('channel')} aria-label="Новый чат" title="Создать командный канал"
          className="rounded-lg bg-blue-50 p-2 text-blue-800 hover:bg-blue-100">
          <UsersRound className="h-4 w-4" />
        </button>
      </div>
      <div className="flex gap-1.5 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl bg-slate-50 px-2.5 focus-within:ring-2 focus-within:ring-blue-500">
          <Search aria-hidden className="h-4 w-4 shrink-0 text-slate-500" />
          <input ref={searchRef} aria-label="Поиск по чатам и участникам" placeholder="Найти чат" value={filter}
            onChange={event => setFilter(event.target.value)}
            className="h-9 min-w-0 flex-1 border-0 bg-transparent text-sm outline-none placeholder:text-slate-500" />
          {filter && (
            <button type="button" aria-label="Очистить поиск чатов" onClick={() => { setFilter(''); searchRef.current?.focus(); }}
              className="rounded p-1 text-slate-500 hover:bg-slate-200"><X className="h-4 w-4" /></button>
          )}
        </div>
        <button type="button" aria-label="Только непрочитанные" title="Только непрочитанные" aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly(value => !value)}
          className={`rounded-xl px-2.5 ${unreadOnly ? 'bg-blue-900 text-white' : 'bg-slate-50 text-slate-600 hover:bg-blue-50'}`}>
          <MessageSquareDot className="h-4 w-4" />
        </button>
      </div>
      <nav className="flex flex-wrap gap-1 border-b border-slate-100 px-2 pb-2" aria-label="Разделы чатов">
        {scopes.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={scope === key} onClick={() => setScope(key)}
            className={`whitespace-nowrap rounded-lg px-1.5 py-1.5 text-xs font-medium ${scope === key ? 'bg-blue-900 text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50'}`}>
            {label}{unread[key] > 0 && (
              <span aria-label={`${unread[key]} непрочитанных`}
                className={key === 'all' ? 'ml-1 tabular-nums' : 'ml-1 inline-block h-1.5 w-1.5 rounded-full bg-rose-500 align-middle'}>
                {key === 'all' && unread[key]}
              </span>
            )}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading ? <p role="status" className="p-3 text-sm text-slate-500">Загрузка…</p>
          : loadFailed ? (
            <div role="alert" className="p-3 text-sm text-slate-600">
              {accessDenied ? 'Чаты недоступны.' : 'Не удалось загрузить чаты.'}
              <button type="button" onClick={onRetry} className="mt-1 block text-blue-700 hover:underline">Повторить загрузку чатов</button>
            </div>
          ) : filtered.length === 0 ? (
            <p role="status" className="p-3 text-sm text-slate-500">
              {query ? 'Подходящих чатов нет.' : unreadOnly ? 'Нет непрочитанных сообщений.' : 'Чатов здесь пока нет.'}
            </p>
          ) : filtered.map(thread => {
            const selected = activeId === thread.id;
            const open = threadActionsFor === thread.id;
            return (
              <div key={thread.id}
                onBlur={event => { if (open && !event.currentTarget.contains(event.relatedTarget)) setThreadActionsFor(null); }}
                onKeyDown={event => {
                  if (open && event.key === 'Escape') {
                    setThreadActionsFor(null);
                    actionRef.current?.focus();
                  }
                }}
                className={`mb-1 rounded-xl ${selected ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                <div className="flex items-center">
                  <button type="button" onClick={() => { setThreadActionsFor(null); onSelect(thread.id); }}
                    aria-current={selected ? 'true' : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl py-2.5 pl-2 text-left">
                    <span aria-hidden className="flex shrink-0"><ThreadAvatar thread={thread} peopleById={peopleById} currentUserId={currentUserId} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-1">
                        <span title={thread.name} className={`truncate text-sm ${selected || thread.unreadCount > 0 ? 'font-semibold text-blue-950' : 'font-medium text-slate-800'}`}>{thread.name}</span>
                        {thread.lastMessageAt && <LastMessageTime value={thread.lastMessageAt} today={today} yesterday={yesterday} />}
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-1">
                        <span className="truncate text-xs text-slate-500">{thread.lastMessagePreview || 'Нет сообщений'}</span>
                        {thread.unreadCount > 0 && (
                          <span aria-label={`${thread.unreadCount} непрочитанных`}
                            className="min-w-[18px] shrink-0 rounded-full bg-blue-600 px-1 text-center text-[11px] font-semibold leading-[18px] text-white">
                            {thread.unreadCount > 99 ? '99+' : thread.unreadCount}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  <button ref={open ? actionRef : null} type="button" aria-expanded={open} aria-label={`Действия с чатом ${thread.name}`}
                    onClick={() => setThreadActionsFor(open ? null : thread.id)}
                    className="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-white hover:text-blue-700"><MoreHorizontal className="h-4 w-4" /></button>
                </div>
                {open && (
                  <div ref={actionsRef} className="flex flex-wrap justify-end gap-1 px-1 pb-1 text-xs text-slate-700">
                    {thread.isArchived ? (
                      <button type="button" onClick={() => changePersonalState(thread.id, 'visible')} className="flex items-center gap-1.5 rounded-lg p-2 hover:bg-blue-100">
                        <ArchiveRestore className="h-3.5 w-3.5" />Вернуть из архива
                      </button>
                    ) : (
                      <>
                        <button type="button" onClick={() => changePersonalState(thread.id, 'hidden')} className="flex items-center gap-1.5 rounded-lg p-2 hover:bg-blue-100">
                          <EyeOff className="h-3.5 w-3.5" />Скрыть у себя
                        </button>
                        <button type="button" onClick={() => changePersonalState(thread.id, 'archived')} className="flex items-center gap-1.5 rounded-lg p-2 hover:bg-blue-100">
                          <Archive className="h-3.5 w-3.5" />В архив
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </aside>
  );
}
