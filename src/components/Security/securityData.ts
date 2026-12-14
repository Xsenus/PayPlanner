import { useCallback, useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import type { SecurityMe } from '../../types/securityCenter';

export function securityError(error: unknown, action: string) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 401 || status === 403) return 'Нет доступа. Проверьте права и войдите в систему заново.';
  if (status === 429) return 'Слишком много попыток. Повторите позже.';
  if (status === 409 || status === 404) return 'Данные изменились. Обновите раздел и проверьте результат.';
  return action;
}

export function validMe(me: SecurityMe, userId: number, admin: boolean) {
  return me?.userId === userId && (!admin || me.admin === true)
    && [me.admin, me.dailyReauth, me.notifyNewDevice, me.notifySwitch, me.trustedOnly, me.singleSession,
      me.totpEnabled, me.enforcedTotp, me.enforcedTrustedOnly, me.enforcedSingleSession, me.pinEnabled,
      me.restrictHours, me.alertAdmins].every(value => typeof value === 'boolean')
    && typeof me.timeZone === 'string' && !!me.timeZone.trim()
    && Number.isInteger(me.accessStart) && Number.isInteger(me.accessEnd) && me.accessStart >= 0
    && me.accessStart < me.accessEnd && me.accessEnd <= 24
    && (!admin || (Number.isInteger(me.retentionDays) && me.retentionDays >= 30 && me.retentionDays <= 730
      && Number.isInteger(me.workStart) && Number.isInteger(me.workEnd) && me.workStart >= 0 && me.workStart < me.workEnd && me.workEnd <= 24))
    && Number.isInteger(me.idleMinutes) && me.idleMinutes >= 0 && me.idleMinutes <= 1440;
}

// Each query owns its response, including retries and identity changes.
export function useSecurityRead<T>(scope: string, load: (signal: AbortSignal) => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const { capture, scope: key } = useDocumentDeliveryOwner(JSON.stringify([scope, attempt]));
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    setState(null);
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void (async () => {
      try {
        const data = await load(controller.signal);
        if (current()) setState({ key, data });
      } catch (error) {
        if (current()) setState({ key, error: securityError(error, 'Не удалось получить данные безопасности.') });
      }
    })();
    return () => controller.abort();
  }, [load, capture, key]);
  const refresh = useCallback(() => setAttempt(previous => previous + 1), []);
  return { ...(state?.key === key ? state : {}), refresh };
}

export interface SecurityAction<T> {
  run: () => Promise<T>;
  accept: (result: T) => void;
  failure: string;
  message?: string;
  confirmation?: { title: string; description: string; confirmLabel: string };
  validate?: (value: T) => boolean;
}

export type Perform = <T>(action: SecurityAction<T>) => Promise<void>;
