import { useEffect, useRef, useState } from 'react';
import { apiService } from '../../services/api';
import { getAuthOperationEpoch } from '../../services/authService';

export const MESSENGER_POSITION_KEY = 'navigation.sidebar.messenger-position.v1';
export type MessengerPosition = { anchorId: string; side: 'before' | 'after' };

function readPosition(raw?: string | null): MessengerPosition | null {
  if (!raw) return null;
  try {
    const value: Partial<MessengerPosition> | null = JSON.parse(raw);
    return value && typeof value.anchorId === 'string' && value.anchorId && value.anchorId !== 'messenger'
      && (value.side === 'before' || value.side === 'after')
      ? { anchorId: value.anchorId, side: value.side }
      : null;
  } catch {
    return null;
  }
}

export function placeMessenger(ids: string[], position: MessengerPosition | null): string[] {
  if (!position || position.anchorId === 'messenger' || !ids.includes('messenger') || !ids.includes(position.anchorId)) return ids;
  const ordered = ids.filter((id) => id !== 'messenger');
  const index = ordered.indexOf(position.anchorId);
  ordered.splice(position.side === 'after' ? index + 1 : index, 0, 'messenger');
  return ordered;
}

type SettingsSession = {
  owner: string;
  controller: AbortController;
  epoch: string | null;
  confirmed: MessengerPosition | null;
  pending?: MessengerPosition;
  ready: boolean;
  saving: boolean;
};

function isCurrent(session: SettingsSession) {
  return !session.controller.signal.aborted && session.epoch === getAuthOperationEpoch();
}

export function useMessengerPosition(owner: string | null) {
  const sessionRef = useRef<SettingsSession | null>(null);
  const [snapshot, setSnapshot] = useState<{ owner: string; position: MessengerPosition | null } | null>(null);

  useEffect(() => {
    if (!owner) return;
    const session: SettingsSession = {
      owner, controller: new AbortController(), epoch: getAuthOperationEpoch(), confirmed: null, ready: false, saving: false,
    };
    sessionRef.current = session;
    const load = async () => {
      let position: MessengerPosition | null = null;
      try {
        const setting = await apiService.getUserSetting(MESSENGER_POSITION_KEY, { signal: session.controller.signal });
        position = readPosition(setting?.value);
      } catch {
        // The default order is usable when the personal setting cannot be read.
      }
      if (!isCurrent(session)) return;
      session.confirmed = position;
      session.ready = true;
      setSnapshot({ owner, position });
    };
    void load();
    return () => { session.controller.abort(); };
  }, [owner]);

  const save = async (position: MessengerPosition, onError: () => void) => {
    const session = sessionRef.current;
    if (!session?.ready || session.owner !== owner || !isCurrent(session)) return;

    session.pending = position;
    setSnapshot({ owner: session.owner, position });
    if (session.saving) return;
    session.saving = true;

    while (session.pending && isCurrent(session)) {
      const next = session.pending;
      session.pending = undefined;
      try {
        await apiService.upsertUserSetting(MESSENGER_POSITION_KEY, JSON.stringify(next), { signal: session.controller.signal });
        session.confirmed = next;
      } catch {
        if (isCurrent(session) && !session.pending) {
          setSnapshot({ owner: session.owner, position: session.confirmed });
          onError();
        }
      }
    }
    session.saving = false;
  };

  const current = owner && snapshot?.owner === owner ? snapshot : null;
  return { ready: current !== null, position: current?.position ?? null, save };
}
