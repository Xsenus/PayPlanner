import { CheckSquare, Users, UserRound } from 'lucide-react';
import { useState } from 'react';
import type { InternalChatPerson, InternalChatThread } from '../../services/internalChatApi';
import { restoredPhotoUrl } from '../../services/restoredRealtime';

type People = ReadonlyMap<number, InternalChatPerson>;

export function PersonAvatar({ person, name, size = 'h-8 w-8' }: {
  person?: InternalChatPerson;
  name?: string;
  size?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const photo = restoredPhotoUrl(person?.photoUrl);
  const initials = (person?.name || name || '').trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toUpperCase();
  return photo && failed !== photo
    ? <img src={photo} loading="lazy" alt="" className={`${size} shrink-0 rounded-full object-cover`} onError={() => setFailed(photo)} />
    : <span aria-hidden="true" className={`${size} inline-flex shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-800`}>
        {initials || <UserRound className="h-4 w-4" />}
      </span>;
}

export function ThreadAvatar({ thread, peopleById, currentUserId }: {
  thread: InternalChatThread;
  peopleById: People;
  currentUserId: number;
}) {
  if (thread.kind === 'direct') {
    const otherId = thread.memberUserIds?.find(id => id !== currentUserId);
    return <PersonAvatar person={otherId ? peopleById.get(otherId) : undefined} name={thread.name} size="h-10 w-10" />;
  }

  const task = thread.kind === 'task';
  return <span aria-hidden="true" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br ${task
    ? 'from-teal-50 to-teal-200 text-teal-800'
    : 'from-blue-50 to-blue-200 text-blue-700'}`}>
    {task ? <CheckSquare className="h-5 w-5" /> : <Users className="h-5 w-5" />}
  </span>;
}
