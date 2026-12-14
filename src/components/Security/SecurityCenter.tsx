import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useDialog } from '../../hooks/useDialog';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import { captureAuthSessionIdentity } from '../../services/authService';
import type { SecurityMe, SecuritySummary } from '../../types/securityCenter';
import { SecurityHistory, type HistoryTab, type HistoryTarget } from './SecurityHistory';
import { PersonalSecurity, SecurityEmployees, SecurityPolicyPanel } from './SecuritySettings';
import { card, danger, ErrorBox, hint, Progress, secondary } from './securityUi';
import { securityError, useSecurityRead, validMe, type Perform } from './securityData';

type Tab = HistoryTab | 'personal' | 'users' | 'policy';
const names: Record<Tab, string> = {
  personal: 'Моя защита', events: 'История', sessions: 'Сеансы', devices: 'Устройства',
  users: 'Сотрудники', policy: 'Общие правила',
};
const metrics: Array<[keyof SecuritySummary, string]> = [
  ['activeSessions', 'Активных сеансов'], ['activeUsers', 'Пользователей в системе'], ['devices', 'Устройств'],
  ['unreviewed', 'Тревог без проверки'], ['logins', 'Входов за сутки'], ['failedLogins', 'Ошибок входа за сутки'], ['switches', 'Смен пользователя за сутки'],
];
const changed = () => window.dispatchEvent(new Event('payplanner:security-settings-changed'));
const expire = () => window.dispatchEvent(new Event('payplanner:auth-session-expired'));

function AdminSummary({ revision }: { revision: number }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const counts = await apiService.securityCenter.summary(signal);
    if (metrics.some(([key]) => !Number.isSafeInteger(counts?.[key]) || counts[key] < 0)) throw new Error();
    return counts;
  }, []);
  const { data, error, refresh } = useSecurityRead(String(revision), load);
  if (error) return <ErrorBox retry={refresh}>{error}</ErrorBox>;
  if (!data) return <Progress label="Загрузка сводки…" />;
  return <dl className="grid grid-cols-2 gap-2 md:grid-cols-4 2xl:grid-cols-7">
    {metrics.map(([key, label]) => <div key={key} className={card}>
      <dt className={hint}>{label}</dt>
      <dd className={`text-xl font-semibold tabular-nums ${key === 'unreviewed' && data[key] ? 'text-amber-800' : 'text-slate-900'}`}>{data[key]}</dd>
    </div>)}
  </dl>;
}

interface SecurityCenterProps {
  admin?: boolean; timeZoneId: string; externalBusy?: boolean; initialSessionId?: string;
  onGuardChange?: (guarded: boolean) => void;
}

type ScreenProps = SecurityCenterProps & { userId: number; admin: boolean };

export function SecurityCenter({ admin = false, ...props }: SecurityCenterProps) {
  const { user, isAdmin } = useAuth();
  const identity = captureAuthSessionIdentity();
  if (!identity.authenticated || !user || (admin && !isAdmin())) return null;
  return <SecurityScreen key={JSON.stringify([identity, user.id, user.role?.id, admin, props.initialSessionId])}
    {...props} userId={user.id} admin={admin} />;
}

function SecurityScreen(props: ScreenProps) {
  const { userId, admin } = props;
  const load = useCallback(async (signal: AbortSignal) => {
    const value = await apiService.securityCenter.me(signal);
    if (!validMe(value, userId, admin)) throw new Error();
    return value;
  }, [userId, admin]);
  const { data, error, refresh } = useSecurityRead(String(userId), load);
  if (error) return <ErrorBox retry={refresh}>{error}</ErrorBox>;
  if (!data) return <Progress label="Загрузка центра безопасности…" />;
  return <Workspace {...props} initial={data} />;
}

function Workspace({ initial, userId, admin, timeZoneId, externalBusy, initialSessionId, onGuardChange }: ScreenProps & { initial: SecurityMe }) {
  const [me, setMe] = useState(initial);
  const [revision, setRevision] = useState(0);
  const [userRevision, setUserRevision] = useState(0);
  const [tab, setTab] = useState<Tab>(admin ? 'events' : 'personal');
  const [target, setTarget] = useState<HistoryTarget>(admin && initialSessionId ? { sessionId: initialSessionId } : {});
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [guarded, setGuarded] = useState(false);
  const { confirm } = useDialog();
  const { begin, busy: pending } = useDocumentDeliveryOwner(JSON.stringify([admin, userId, tab]));
  const busy = pending || !!externalBusy;
  useEffect(() => { onGuardChange?.(pending || guarded); }, [onGuardChange, pending, guarded]);
  useEffect(() => () => onGuardChange?.(false), [onGuardChange]);
  const loadUsers = useCallback(async (signal: AbortSignal) => {
    if (!admin) return [];
    const users = await apiService.securityCenter.users(signal);
    if (!Array.isArray(users) || !users.every(user => Number.isSafeInteger(user.id) && user.id > 0
      && typeof user.name === 'string' && [user.totpEnabled, user.requireTotp, user.trustedOnly, user.singleSession]
        .every(flag => typeof flag === 'boolean'))) throw new Error();
    return users;
  }, [admin]);
  const users = useSecurityRead(JSON.stringify([admin, userRevision]), loadUsers);
  const perform: Perform = async action => {
    if (busy) return;
    const operation = begin('write');
    if (!operation) return;
    setError(''); setNotice('');
    try {
      if (action.confirmation) {
        const ok = await confirm({ ...action.confirmation, cancelLabel: 'Отмена', variant: 'danger' });
        if (!operation.isCurrent() || !ok) return;
      }
      const result = await action.run();
      if (!operation.isCurrent()) return;
      if (action.validate && !action.validate(result)) {
        setError('Сервер не подтвердил результат. Откройте раздел заново и проверьте изменения.');
        return;
      }
      action.accept(result);
      if (action.message) setNotice(action.message);
    } catch (reason) {
      if (operation.isCurrent()) setError(securityError(reason, action.failure));
    } finally {
      operation.finish();
    }
  };
  const onSave = (updated: SecurityMe) => { setMe(updated); changed(); };
  const navigate = (next: Tab, nextTarget: HistoryTarget = {}) => {
    if (busy || guarded) return;
    setError(''); setNotice('');
    setTarget(nextTarget); setTab(next);
  };
  const refresh = () => setRevision(value => value + 1);
  const refreshUsers = () => { setUserRevision(value => value + 1); refresh(); };
  const revokeAll = (id: number, name: string) => {
    void perform({
      confirmation: { title: 'Завершить все сеансы?', confirmLabel: 'Завершить все',
        description: id === userId ? 'Вы выйдете из системы на всех устройствах, включая это.' : `Сотрудник ${name} выйдет из системы на всех устройствах.` },
      run: () => apiService.securityCenter.revokeAll(id),
      accept: () => { if (id === userId) expire(); else refresh(); },
      failure: 'Не удалось завершить сеансы.', message: 'Сеансы завершены.',
    });
  };
  const tabs: Tab[] = admin ? ['events', 'sessions', 'devices', 'users', 'policy'] : ['personal', 'sessions', 'devices', 'events'];

  return <section aria-label="Центр безопасности" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
        <ShieldCheck aria-hidden className="h-5 w-5 text-blue-700" /> Центр безопасности
      </h2>
      {tab !== 'personal' && tab !== 'policy' && <button type="button" className={secondary} disabled={busy || guarded}
        onClick={() => { setError(''); setNotice(''); refreshUsers(); }}>
        <RefreshCw aria-hidden className="h-4 w-4" /> Обновить
      </button>}
    </div>
    {admin && <AdminSummary revision={revision} />}
    <nav aria-label="Разделы безопасности" className="flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map(item => <button type="button" key={item} aria-current={tab === item ? 'page' : undefined}
        className={`border-b-2 px-2 py-2 text-sm font-semibold disabled:opacity-50 ${tab === item
          ? 'border-blue-600 text-blue-800' : 'border-transparent text-slate-600 hover:text-blue-800'}`}
        disabled={busy || guarded} onClick={() => navigate(item)}>{names[item]}</button>)}
    </nav>
    {error && <ErrorBox>{error}</ErrorBox>}
    {notice && <div role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800">{notice}</div>}
    {pending && <Progress label="Сохранение изменений…" />}
    {admin && users.error && <ErrorBox retry={users.refresh}>Список сотрудников недоступен. {users.error}</ErrorBox>}
    {!admin && tab === 'personal' && <PersonalSecurity me={me} onSave={onSave} busy={busy} perform={perform}
      guarded={guarded} onGuard={setGuarded} onDevices={() => navigate('devices')} />}
    {admin && tab === 'policy' && <SecurityPolicyPanel me={me} busy={busy} perform={perform} onSave={onSave} />}
    {admin && tab === 'users' && (users.data
      ? <SecurityEmployees users={users.data} busy={busy} perform={perform} onSaved={() => { changed(); refreshUsers(); }}
          onHistory={id => navigate('events', { userId: id })} revoke={revokeAll} />
      : !users.error && <Progress label="Загрузка сотрудников…" />)}
    {(tab === 'sessions' || tab === 'devices' || tab === 'events') && <>
      {!admin && tab === 'sessions' && <button type="button" className={danger} disabled={busy}
        onClick={() => revokeAll(userId, '')}>Завершить все мои сеансы</button>}
      <SecurityHistory key={JSON.stringify([tab, target, timeZoneId])} me={me} admin={admin} tab={tab}
        target={target} users={users.data} busy={busy} perform={perform} timeZoneId={timeZoneId}
        revision={revision} onHistory={selection => navigate('events', selection)} onChanged={refresh} />
    </>}
  </section>;
}
