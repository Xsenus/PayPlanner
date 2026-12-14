import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { Login } from './Login';

const shell = 'min-h-screen flex items-center justify-center bg-slate-100 p-4';
const panel = 'w-full max-w-md space-y-5 rounded-2xl bg-white p-6 text-slate-900 shadow-lg sm:p-8';
const primary = 'w-full rounded-lg bg-slate-900 px-4 py-3 font-medium text-white disabled:opacity-50';
const secondary = 'w-full rounded-lg border border-slate-200 px-4 py-3 text-sm hover:bg-slate-50 disabled:opacity-50';

function SecondFactor({ expiresAt }: { expiresAt: number }) {
  const { verifySecondFactor, switchUser } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || expired || !code.trim()) return;
    setBusy(true);
    setError('');
    try {
      await verifySecondFactor(code.trim());
    } catch (reason) {
      if (reason && typeof reason === 'object' && 'code' in reason && reason.code === 'ChallengeExpired')
        setExpired(true);
      else if (reason instanceof Error && !(reason instanceof TypeError)) setError(reason.message);
      else setError('Не удалось подтвердить вход. Проверьте подключение и повторите попытку.');
    } finally {
      setCode('');
      setBusy(false);
    }
  };

  return (
    <main className={shell}>
      <form className={panel} onSubmit={submit}>
        <h1 className="text-2xl font-bold">Подтверждение входа</h1>
        {expired ? (
          <p role="alert">Время подтверждения истекло. Войдите заново.</p>
        ) : (
          <>
            <p id="code-hint" className="text-sm text-slate-600">
              Введите 6 цифр из приложения-аутентификатора или одноразовый резервный код.
            </p>
            <label htmlFor="security-code" className="block text-sm font-medium">Код подтверждения</label>
            <input
              id="security-code"
              className="w-full rounded-lg border border-slate-300 px-4 py-3"
              aria-describedby="code-hint"
              value={code}
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
              maxLength={64}
              required
              onChange={event => setCode(event.target.value)}
            />
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <button className={primary} disabled={busy || !code.trim()} type="submit">
              {busy ? 'Проверяем…' : 'Подтвердить вход'}
            </button>
          </>
        )}
        <button className={secondary} type="button" disabled={busy} onClick={switchUser}>
          {expired ? 'Вернуться ко входу' : 'Сменить пользователя'}
        </button>
      </form>
    </main>
  );
}

function PinUnlock() {
  const { unlock, switchUser, requireLogin } = useAuth();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !/^\d{6,12}$/.test(pin)) return;
    setBusy(true);
    setError('');
    try {
      await unlock(pin);
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof TypeError)
        ? reason.message : 'Проверьте подключение и повторите попытку.');
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  return (
    <main className={shell}>
      <form className={panel} onSubmit={submit}>
        <h1 className="text-2xl font-bold">Сеанс заблокирован</h1>
        <label className="block text-sm font-medium" htmlFor="unlock-pin">PIN из 6–12 цифр</label>
        <input
          className="w-full rounded-lg border border-slate-300 px-4 py-3"
          id="unlock-pin"
          type="password"
          autoComplete="off"
          inputMode="numeric"
          pattern="[0-9]{6,12}"
          minLength={6}
          maxLength={12}
          required
          value={pin}
          onChange={event => setPin(event.target.value.replace(/\D/g, ''))}
          disabled={busy}
        />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button className={primary} type="submit" disabled={busy || pin.length < 6}>
          {busy ? 'Проверяем…' : 'Разблокировать'}
        </button>
        <button className={secondary} type="button" disabled={busy} onClick={requireLogin}>Войти заново</button>
        <button className={secondary} type="button" disabled={busy} onClick={switchUser}>Сменить пользователя</button>
      </form>
    </main>
  );
}

/** Remove the whole workspace, including dialogs and notifications, when a login is interrupted. */
export function SessionBoundary({ children }: { children: ReactNode }) {
  const { secondFactorExpiresAt, lockReason, loading, switchUser, resumeSession } = useAuth();
  if (secondFactorExpiresAt) return <SecondFactor expiresAt={secondFactorExpiresAt} />;
  if (lockReason === 'pin') return <PinUnlock />;
  if (lockReason === 'expired' || lockReason === 'hours') return <Login locked />;
  if (!lockReason) return children;

  return (
    <main className={shell}>
      <section className={panel}>
        <h1 className="text-2xl font-bold">Сеанс заблокирован</h1>
        <p role="status">{lockReason === 'replaced'
          ? 'В другой вкладке изменился пользователь или завершён сеанс.'
          : 'Не удалось проверить сеанс. Проверьте подключение и повторите попытку.'}</p>
        <button className={primary} type="button" disabled={loading} onClick={resumeSession}>
          {loading ? 'Проверяем…' : 'Повторить проверку'}
        </button>
        <button className={secondary} type="button" disabled={loading} onClick={switchUser}>
          Сменить пользователя
        </button>
      </section>
    </main>
  );
}
