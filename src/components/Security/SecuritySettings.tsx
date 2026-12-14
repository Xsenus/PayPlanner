import { useCallback, useEffect, useState } from 'react';
import { Search, ShieldCheck } from 'lucide-react';
import { apiService } from '../../services/api';
import type { SecurityMe, SecurityUser } from '../../types/securityCenter';
import { pinInvoiceKey, readPinInvoiceMode, savePinInvoiceMode, type PinInvoiceMode } from '../../utils/pinInvoice';
import { getZonedParts } from '../../utils/timeZoneDate';
import { TablePagination } from '../ui/TablePagination';
import { TwoFactorPanel } from './TwoFactorPanel';
import { card, danger, ErrorBox, field, hint, input, primary, secondary, Toggle } from './securityUi';
import { useSecurityRead, validMe, type Perform } from './securityData';

interface CommonProps {
  me: SecurityMe;
  busy: boolean;
  perform: Perform;
  onSave: (me: SecurityMe) => void;
}

function InvoiceLockChoice({ userId, busy }: { userId: number; busy: boolean }) {
  const [mode, setMode] = useState(() => readPinInvoiceMode(userId));
  const [status, setStatus] = useState<'saved' | 'failed' | null>(null);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && event.key !== pinInvoiceKey(userId)) return;
      setMode(readPinInvoiceMode(userId));
      setStatus(null);
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [userId]);
  const change = (choice: PinInvoiceMode) => {
    const saved = savePinInvoiceMode(userId, choice);
    setMode(readPinInvoiceMode(userId));
    setStatus(saved ? 'saved' : 'failed');
  };
  return <fieldset disabled={busy || mode === null} className="space-y-2 border-t border-slate-200 pt-3">
    <legend className="text-sm font-medium text-slate-900">Несохранённые правки счёта при блокировке PIN</legend>
    <label className="flex items-start gap-2 text-sm">
      <input type="radio" name="invoice-lock" checked={mode === 'memory'} onChange={() => change('memory')} />
      Восстанавливать после ввода PIN в этой вкладке
    </label>
    <label className="flex items-start gap-2 text-sm">
      <input type="radio" name="invoice-lock" checked={mode !== 'memory'} onChange={() => change('discard')} />
      Сбрасывать при блокировке
    </label>
    <p className={hint}>Выбор действует для вашей учётной записи в этом браузере и сохраняется сразу.
      Правки открытого счёта в разделе «Счета» можно вернуть только в том же сеансе.
      Смена пользователя и перезагрузка страницы удаляют их из памяти. Сохранённые черновики не меняются.</p>
    {mode === null ? <ErrorBox>Хранилище браузера недоступно. При блокировке правки сбросятся.</ErrorBox>
      : status === 'failed' ? <ErrorBox>Не удалось сохранить выбор. Проверьте настройки браузера.</ErrorBox>
      : status === 'saved' ? <p role="status" className={hint}>Выбор сохранён в этом браузере.</p> : null}
  </fieldset>;
}

function PinPanel({ me, onSave, busy, perform }: CommonProps) {
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [invalid, setInvalid] = useState(false);
  const clear = () => { setPin(''); setRepeat(''); setInvalid(false); };
  const save = (disable: boolean) => {
    if (!disable && (!/^\d{6,12}$/.test(pin) || pin !== repeat)) {
      setInvalid(true);
      return;
    }
    clear();
    void perform({
      confirmation: disable ? { title: 'Отключить PIN?', confirmLabel: 'Отключить',
        description: 'После бездействия вам потребуется снова войти в систему.' } : undefined,
      run: () => apiService.securityCenter.savePin(disable ? '' : pin),
      accept: () => { setEditing(false); onSave({ ...me, pinEnabled: !disable }); },
      failure: 'Не удалось изменить PIN. Войдите заново и повторите попытку.',
      message: disable ? 'PIN отключён.' : 'PIN сохранён.',
    });
  };
  return <div className={card + ' space-y-2'}>
    <h3 className="font-semibold text-slate-900">PIN для разблокировки · {me.pinEnabled ? 'включён' : 'отключён'}</h3>
    <p className={hint}>PIN действует только после бездействия. При смене дня повторный вход сохраняется, если он включён.
      Менять PIN можно в течение 15 минут после входа.</p>
    {editing ? <form autoComplete="off" onSubmit={event => { event.preventDefault(); save(false); }}>
      <fieldset className="flex min-w-0 flex-wrap items-end gap-2" disabled={busy}>
        <label className={field}>Новый PIN
          <input className={input} type="password" autoComplete="new-password" inputMode="numeric" maxLength={12}
            value={pin} onChange={event => { setPin(event.target.value); setInvalid(false); }} />
        </label>
        <label className={field}>Повторите PIN
          <input className={input} type="password" autoComplete="new-password" inputMode="numeric" maxLength={12}
            value={repeat} onChange={event => { setRepeat(event.target.value); setInvalid(false); }} />
        </label>
        <button type="submit" className={primary}>Сохранить PIN</button>
        <button type="button" className={secondary} onClick={() => { clear(); setEditing(false); }}>Отмена</button>
      </fieldset>
      {invalid ? <ErrorBox>Дважды введите одинаковый PIN из 6–12 цифр.</ErrorBox> : <p className={hint}>От 6 до 12 цифр.</p>}
    </form> : <div className="flex flex-wrap gap-2">
      <button type="button" className={secondary} disabled={busy} onClick={() => setEditing(true)}>{me.pinEnabled ? 'Изменить PIN' : 'Задать PIN'}</button>
      {me.pinEnabled && <button type="button" className={danger} disabled={busy} onClick={() => save(true)}>Отключить PIN</button>}
    </div>}
    <InvoiceLockChoice key={me.userId} userId={me.userId} busy={busy} />
  </div>;
}

export function PersonalSecurity({ me, onSave, busy, perform, guarded, onGuard, onDevices }: CommonProps & {
  guarded: boolean; onGuard: (value: boolean) => void; onDevices: () => void;
}) {
  const [idle, setIdle] = useState(String(me.idleMinutes));
  const [draft, setDraft] = useState(me);
  const [invalid, setInvalid] = useState(false);
  const [hoursError, setHoursError] = useState('');
  const [start, setStart] = useState(String(me.accessStart));
  const [end, setEnd] = useState(String(me.accessEnd));
  const currentDevice = useCallback(async (signal: AbortSignal) => {
    if (!me.currentDeviceId) return false;
    const page = await apiService.securityCenter.devices({ userId: me.userId, deviceId: me.currentDeviceId, page: 1, pageSize: 1 }, signal);
    return page.items.some(item => item.userId === me.userId && item.id === me.currentDeviceId && item.trusted && !item.blocked);
  }, [me.currentDeviceId, me.userId]);
  const device = useSecurityRead(JSON.stringify([me.userId, me.currentDeviceId]), currentDevice);
  const submit = () => {
    const idleMinutes = Number(idle);
    if (!idle.trim() || !Number.isInteger(idleMinutes) || idleMinutes < 0 || idleMinutes > 1440) {
      setInvalid(true);
      return;
    }
    const accessStart = draft.restrictHours ? Number(start) : me.accessStart;
    const accessEnd = draft.restrictHours ? Number(end) : me.accessEnd;
    if (draft.restrictHours) {
      if (![start, end].every(value => /^\d+$/.test(value)) || accessStart > 23 || accessEnd > 24 || accessStart >= accessEnd) {
        setHoursError('Укажите целые часы от 0 до 24. Начало должно быть раньше окончания.');
        return;
      }
      const hour = getZonedParts(new Date(), me.timeZone)?.hour;
      if (hour === undefined || hour < accessStart || hour >= accessEnd) {
        setHoursError('Сохранить ограничение можно только в выбранные часы доступа.');
        return;
      }
    }
    setHoursError('');
    const { dailyReauth, notifyNewDevice, notifySwitch, singleSession, trustedOnly, restrictHours } = draft;
    const endsOtherSessions = idleMinutes !== me.idleMinutes || dailyReauth !== me.dailyReauth
      || restrictHours !== me.restrictHours || accessStart !== me.accessStart || accessEnd !== me.accessEnd
      || singleSession || me.enforcedSingleSession || trustedOnly;
    void perform({
      confirmation: endsOtherSessions ? { title: 'Сохранить правила входа?',
        description: 'Остальные сеансы завершатся. На других устройствах потребуется снова войти в систему.',
        confirmLabel: 'Сохранить' } : undefined,
      run: () => apiService.securityCenter.saveMe({ idleMinutes, dailyReauth, notifyNewDevice, notifySwitch,
        singleSession, trustedOnly, restrictHours, accessStart, accessEnd }),
      validate: data => validMe(data, me.userId, false),
      accept: data => {
        setDraft(data); setIdle(String(data.idleMinutes)); setStart(String(data.accessStart)); setEnd(String(data.accessEnd));
        onSave(data);
      },
      failure: 'Не удалось изменить настройки. Проверьте доверие к устройству и время последнего входа.',
      message: 'Личные настройки безопасности сохранены.',
    });
  };
  return <div className="space-y-3">
    <form className={card} onSubmit={event => { event.preventDefault(); submit(); }} noValidate>
      <h3 className="font-semibold text-slate-900">Защита учётной записи</h3>
      <fieldset disabled={busy || guarded} className="mt-2 grid min-w-0 gap-3 lg:grid-cols-2">
        <div className="space-y-1">
          <label className={field + ' max-w-xs'}>
            Блокировка при бездействии, минут
            <input className={input} type="number" min={0} max={1440} value={idle} aria-invalid={invalid}
              onChange={event => { setIdle(event.target.value); setInvalid(false); }} />
          </label>
          <p className={hint}>От 1 до 1440 минут. Укажите 0, чтобы отключить блокировку.</p>
          {invalid && <ErrorBox>Введите целое число от 0 до 1440.</ErrorBox>}
          <Toggle checked={draft.dailyReauth} onChange={dailyReauth => setDraft({ ...draft, dailyReauth })}>Входить заново каждый день</Toggle>
          <Toggle checked={me.enforcedSingleSession || draft.singleSession} disabled={me.enforcedSingleSession}
            onChange={singleSession => setDraft({ ...draft, singleSession })}>
            Только один сеанс{me.enforcedSingleSession && ' · требует администратор'}
          </Toggle>
          <Toggle checked={me.enforcedTrustedOnly || draft.trustedOnly}
            disabled={me.enforcedTrustedOnly || (!draft.trustedOnly && device.data !== true)}
            onChange={trustedOnly => setDraft({ ...draft, trustedOnly })}>
            Вход только с доверенных устройств{me.enforcedTrustedOnly && ' · требует администратор'}
          </Toggle>
          {device.error ? <ErrorBox retry={device.refresh}>{device.error}</ErrorBox>
            : device.data === false && !me.enforcedTrustedOnly && <p className={hint}>Чтобы включить ограничение, добавьте текущее устройство в доверенные на вкладке «Устройства».</p>}
        </div>
        <div>
          <h4 className="text-sm font-semibold text-slate-800">Уведомлять меня</h4>
          <Toggle checked={draft.notifyNewDevice} onChange={notifyNewDevice => setDraft({ ...draft, notifyNewDevice })}>При входе с нового устройства</Toggle>
          <Toggle checked={draft.notifySwitch} onChange={notifySwitch => setDraft({ ...draft, notifySwitch })}>При смене пользователя на устройстве</Toggle>
          <p className={hint + ' mt-2'}>Менять ограничения на устройства и число сеансов можно в течение 15 минут после входа.</p>
          <button type="button" className="mt-2 text-sm font-semibold text-blue-700 hover:underline" onClick={onDevices}>Управление устройствами</button>
          <Toggle checked={draft.restrictHours} onChange={restrictHours => { setDraft({ ...draft, restrictHours }); setHoursError(''); }}>
            Ограничить часы доступа
          </Toggle>
          {draft.restrictHours && <div className="space-y-1">
            <div className="grid grid-cols-2 gap-2">
              <label className={field}>С какого часа
                <input className={input} type="number" min={0} max={23} value={start}
                  onChange={event => { setStart(event.target.value); setHoursError(''); }} />
              </label>
              <label className={field}>До какого часа
                <input className={input} type="number" min={1} max={24} value={end}
                  onChange={event => { setEnd(event.target.value); setHoursError(''); }} />
              </label>
            </div>
            <p className={hint}>{me.timeZone} · Каждый день. Вне интервала вход и сеансы блокируются.
              Сохраните правило в разрешённые часы.</p>
            {hoursError && <ErrorBox>{hoursError}</ErrorBox>}
          </div>}
        </div>
        <div className="lg:col-span-2">
          <button type="submit" className={primary}>Сохранить личные настройки</button>
        </div>
      </fieldset>
    </form>
    <PinPanel me={me} onSave={onSave} busy={busy || guarded} perform={perform} />
    <TwoFactorPanel me={me} onChange={totpEnabled => onSave({ ...me, totpEnabled })} busy={busy} perform={perform} onGuard={onGuard} />
  </div>;
}

export function SecurityPolicyPanel({ me, onSave, busy, perform }: CommonProps) {
  const [days, setDays] = useState(String(me.retentionDays));
  const [start, setStart] = useState(String(me.workStart));
  const [end, setEnd] = useState(String(me.workEnd));
  const [alertAdmins, setAlertAdmins] = useState(me.alertAdmins);
  const [invalid, setInvalid] = useState(false);
  const submit = () => {
    const [retentionDays, workStart, workEnd] = [days, start, end].map(Number);
    if (![days, start, end].every(text => /^\d+$/.test(text)) || retentionDays < 30 || retentionDays > 730
      || workStart < 0 || workStart > 23 || workEnd <= workStart || workEnd > 24) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void perform({
      run: () => apiService.securityCenter.savePolicy({ retentionDays, workStart, workEnd, alertAdmins }),
      validate: value => validMe(value, me.userId, true),
      accept: value => {
        setDays(String(value.retentionDays)); setStart(String(value.workStart)); setEnd(String(value.workEnd));
        setAlertAdmins(value.alertAdmins); onSave(value);
      },
      failure: 'Не удалось сохранить правила безопасности.',
      message: 'Правила безопасности сохранены.',
    });
  };
  return <form className={card} noValidate onSubmit={event => { event.preventDefault(); submit(); }}>
    <h3 className="font-semibold text-slate-900">Общие правила</h3>
    <fieldset className="mt-3 min-w-0 space-y-3" disabled={busy}>
      <div className="grid gap-3 md:grid-cols-3">
        <label className={field}>Хранить историю, дней
          <input className={input} type="number" min={30} max={730} value={days} onChange={e => setDays(e.target.value)} />
        </label>
        <label className={field}>Начало рабочего дня, час
          <input className={input} type="number" min={0} max={23} value={start} onChange={e => setStart(e.target.value)} />
        </label>
        <label className={field}>Конец рабочего дня, час
          <input className={input} type="number" min={1} max={24} value={end} onChange={e => setEnd(e.target.value)} />
        </label>
      </div>
      <p className={hint}>Хранение от 30 до 730 дней. Время вне рабочего интервала учитывается в журнале входов.</p>
      <Toggle checked={alertAdmins} onChange={setAlertAdmins}>Уведомлять администраторов о тревожных событиях</Toggle>
      {invalid && <ErrorBox>Проверьте срок хранения и часы работы. Начало должно быть раньше конца, в пределах суток от 0 до 24.</ErrorBox>}
      <button className={primary} type="submit">Сохранить общие правила</button>
    </fieldset>
  </form>;
}

function EmployeeRow({ user, busy, perform, refresh, onHistory, onRevoke }: {
  user: SecurityUser; busy: boolean; perform: Perform; refresh: () => void; onHistory: () => void; onRevoke: () => void;
}) {
  const [draft, setDraft] = useState(user);
  const changed = draft.requireTotp !== user.requireTotp || draft.trustedOnly !== user.trustedOnly || draft.singleSession !== user.singleSession;
  return <li className="min-w-0 space-y-2 py-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="break-words text-sm font-semibold text-slate-900">{user.name}</span>
      <span className={hint}>№ {user.id}</span>
      <span className={hint}>{user.totpEnabled ? '2FA подключена' : '2FA не настроена'}</span>
    </div>
    <fieldset disabled={busy} className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
      <Toggle checked={draft.requireTotp} disabled={!user.totpEnabled && !draft.requireTotp}
        onChange={requireTotp => setDraft({ ...draft, requireTotp })}>Требовать 2FA</Toggle>
      <Toggle checked={draft.trustedOnly} onChange={trustedOnly => setDraft({ ...draft, trustedOnly })}>Только доверенные устройства</Toggle>
      <Toggle checked={draft.singleSession} onChange={singleSession => setDraft({ ...draft, singleSession })}>Один сеанс</Toggle>
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={busy || !changed} onClick={() => void perform({
        confirmation: draft.requireTotp || draft.trustedOnly || draft.singleSession
          ? { title: 'Сохранить ограничения?', confirmLabel: 'Сохранить',
              description: `Правила вступят в силу сразу. Сеансы сотрудника «${user.name}» завершатся, кроме вашего текущего сеанса.` }
          : undefined,
        run: () => apiService.securityCenter.saveUserPolicy(user.id, draft), accept: refresh,
        failure: 'Проверьте настройку 2FA и наличие доверенного устройства у сотрудника.',
        message: 'Ограничения сотрудника обновлены.',
      })}>Сохранить ограничения</button>
      <button type="button" className={secondary} disabled={busy} onClick={onHistory}>История</button>
      <button type="button" className={danger} disabled={busy} onClick={onRevoke}>Завершить все сеансы</button>
    </div>
  </li>;
}

export function SecurityEmployees({ users, busy, perform, onHistory, revoke, onSaved }: {
  users: SecurityUser[]; busy: boolean; perform: Perform; onHistory: (id: number) => void;
  revoke: (id: number, name: string) => void; onSaved: () => void;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const filtered = users.filter(user => user.name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru'))
    || String(user.id) === search.trim());
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  return <section className={card}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="inline-flex items-center gap-2 font-semibold text-slate-900"><ShieldCheck aria-hidden className="h-4 w-4" /> Ограничения сотрудников</h3>
      <label className="relative">
        <Search aria-hidden className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" />
        <input className={input + ' pl-8'} type="search" placeholder="Имя или номер" aria-label="Поиск сотрудника"
          value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
      </label>
    </div>
    <p className={hint + ' mt-2'}>Менять правила можно в течение 15 минут после входа. Для обязательной 2FA сотрудник должен
      подключить её в профиле. Для ограничения входа ему нужно доверенное устройство.</p>
    <ul className="divide-y divide-slate-200">
      {filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(user => <EmployeeRow
        key={user.id} user={user} busy={busy} perform={perform} refresh={onSaved}
        onHistory={() => onHistory(user.id)} onRevoke={() => revoke(user.id, user.name)} />)}
    </ul>
    {!filtered.length && <p className="py-3 text-sm text-slate-600">Сотрудников по этому запросу нет.</p>}
    <TablePagination page={currentPage} totalPages={Math.ceil(filtered.length / pageSize)} totalItems={filtered.length} pageSize={pageSize}
      pageSizeOptions={[10, 20, 50]} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
  </section>;
}
