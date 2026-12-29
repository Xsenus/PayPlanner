import { Archive, Bell, FileText, Image, Info, Paperclip, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { InternalChatMessage, InternalChatNotificationMode, InternalChatPerson, InternalChatThread } from '../../services/internalChatApi';
import { PersonAvatar, ThreadAvatar } from './ChatAvatars';

export function NotificationSelect({ mode, onChange }: {
  mode: InternalChatNotificationMode;
  onChange: (mode: InternalChatNotificationMode) => void;
}) {
  return <select value={mode} onChange={(event) => onChange(event.target.value as InternalChatNotificationMode)}
    className="h-9 min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700" aria-label="Уведомления чата">
    <option value="all">Все уведомления</option>
    <option value="mentions">Только упоминания</option>
    <option value="muted">Отключены</option>
  </select>;
}

type DetailsProps = {
  thread: InternalChatThread;
  currentUserId: number;
  people: ReadonlyMap<number, InternalChatPerson>;
  messages: InternalChatMessage[];
  onProfile: (person: InternalChatPerson) => void;
  onMessage: (id: number) => void;
  onClose: () => void;
  onMode: (mode: InternalChatNotificationMode) => void;
  onArchive: () => void;
};

const section = 'rounded-xl border border-slate-100 bg-white p-3';
const heading = 'flex items-center gap-2 text-xs font-semibold text-slate-800';
const date = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });

export function ChatDetails({ thread, currentUserId, people, messages, onClose, onProfile, onMessage, onArchive, onMode }: DetailsProps) {
  const [allPeople, setAllPeople] = useState(false);
  const [allFiles, setAllFiles] = useState(false);
  const members = thread.memberUserIds ?? [];
  const guests = new Set(thread.guestUserIds);
  // Reuse the visible page. Mounting a second preview would fetch each image twice.
  const files = useMemo(() => messages.slice().reverse().flatMap(message => message.deletedAt
    ? [] : message.attachments.map(file => ({ file, messageId: message.id, at: message.createdAt }))), [messages]);

  return (
    <section aria-label="Информация о чате" className="h-full space-y-2 overflow-y-auto bg-slate-50 p-2">
      <div className={section}>
        <div className="flex items-center justify-between gap-2">
          <h2 className={heading}><Info size={15} />Информация о чате</h2>
          <button type="button" className="rounded-lg p-1 text-slate-600 hover:bg-slate-100" onClick={onClose} aria-label="Закрыть информацию о чате"><X size={16} /></button>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <ThreadAvatar thread={thread} currentUserId={currentUserId} peopleById={people} />
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-slate-900">{thread.name}</p>
            <p className="text-xs text-slate-500">{thread.kind === 'direct' ? 'Личный диалог' : thread.kind === 'task' ? 'Чат задачи' : 'Командный канал'}</p>
          </div>
        </div>
      </div>
      <div className={section}>
        <h3 className={heading}><Users size={15} />Участники ({members.length})</h3>
        <ul className="mt-2 space-y-1">
          {(allPeople ? members : members.slice(0, 6)).map(id => {
            const person = people.get(id);
            const title = person?.name || (id === currentUserId ? 'Вы' : 'Участник');
            return <li key={id}>
              <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-lg py-1 text-left text-xs enabled:hover:bg-blue-50"
                disabled={!person} onClick={() => person && onProfile(person)}>
                <PersonAvatar person={person} />
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-800" title={title}>{title}</span>
                  {id === currentUserId && person ? <span className="text-slate-500">Вы</span>
                    : guests.has(id) ? <span className="text-slate-500">Гость</span> : null}
                </span>
              </button>
            </li>;
          })}
        </ul>
        {members.length > 6 && <button type="button" aria-expanded={allPeople} onClick={() => setAllPeople(!allPeople)}
          className="mt-1 py-1 text-xs text-blue-700">{allPeople ? 'Свернуть список' : 'Все участники'}</button>}
      </div>
      <div className={section}>
        <h3 className={heading}><Paperclip size={15} />Файлы и медиа</h3>
        <p className="mt-1 text-xs text-slate-500">{files.length ? 'Из загруженных сообщений' : 'В загруженных сообщениях нет файлов.'}</p>
        {(allFiles ? files : files.slice(0, 5)).map(({ file, messageId, at }) => (
          <button key={file.id} type="button" onClick={() => onMessage(messageId)}
            className="mt-1 flex w-full items-center gap-2 rounded-lg py-1.5 text-left hover:bg-blue-50"
            aria-label={`К сообщению с файлом ${file.fileName}`} title={file.fileName}>
            <span className="rounded-lg bg-blue-50 p-2 text-blue-600">
              {file.contentType.startsWith('image/') ? <Image size={16} /> : <FileText size={16} />}
            </span>
            <span className="min-w-0 text-xs">
              <span className="block truncate font-medium text-slate-800">{file.fileName}</span>
              <time dateTime={at} className="text-slate-500">{date.format(new Date(at))}</time>
            </span>
          </button>
        ))}
        {files.length > 5 && <button type="button" aria-expanded={allFiles} onClick={() => setAllFiles(!allFiles)}
          className="mt-2 text-xs text-blue-700">{allFiles ? 'Свернуть файлы' : `Показать все загруженные (${files.length})`}</button>}
      </div>
      <div className={`${section} flex flex-col gap-2`}>
        <h3 className={heading}><Bell size={15} />Уведомления чата</h3>
        <NotificationSelect mode={thread.notificationMode} onChange={onMode} />
        <button type="button" onClick={onArchive} className="flex items-center gap-2 rounded-lg py-2 text-xs text-slate-700 hover:bg-slate-100">
          <Archive size={15} />{thread.isArchived ? 'Извлечь чат из архива' : 'Архивировать чат'}
        </button>
      </div>
    </section>
  );
}
