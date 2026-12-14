import { useState } from 'react';
import { Eye, EyeOff, UserPlus } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import type { ApiError } from '../../services/authService';
import { ExternalAuthPanel } from './ExternalAuthPanel';

interface LoginProps {
  locked?: boolean;
  onShowRegister?: () => void;
  onPendingApproval?: () => void;
}

function hasCode(error: unknown): error is ApiError {
  return error instanceof Error && 'code' in error;
}

export const Login = ({ onShowRegister, onPendingApproval, locked = false }: LoginProps) => {
  const { signIn, switchUser, rememberedAccount, lockReason } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);

    try {
      await signIn(email, password);
    } catch (nextError: unknown) {
      if (hasCode(nextError)) {
        if (nextError.code === 'PendingApproval') {
          if (onPendingApproval) onPendingApproval();
          else setError('Ваш аккаунт ожидает одобрения администратором.');
          setLoading(false);
          return;
        }

        if (nextError.code === 'UserInactive') {
          setError('Ваш аккаунт отключен. Обратитесь к администратору.');
          setLoading(false);
          return;
        }
      }

      if (nextError instanceof Error) {
        setError(nextError.message?.trim() || 'Не удалось войти. Проверьте email и пароль.');
      } else {
        setError('Не удалось войти. Проверьте email и пароль.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-xl p-8">
          <div className="flex items-center justify-center mb-8">
            <img src="/logo.png" alt="ElitPravo CRM" className="h-28 w-auto object-contain" />
          </div>

          <h1 className="text-3xl font-bold text-center text-slate-900 mb-2">
            {locked ? 'Сеанс заблокирован' : 'Вход в аккаунт'}
          </h1>
          <p className="text-center text-slate-600 mb-8">
            {lockReason === 'hours' ? 'Рабочее время закончилось. Повторите вход в разрешённые часы.'
              : locked ? 'Срок сеанса истёк или доступ отозван. Войдите снова.' : 'Войдите, чтобы продолжить работу в crm.elitpravo.com'}
          </p>

          {error && (
            <div role="alert" className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-6">
            {(!locked || !rememberedAccount) && <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-700 mb-2">
                Email
              </label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-transparent transition-all"
                placeholder="you@example.com"
                required
                maxLength={320}
                autoComplete="email"
              />
            </div>}

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-700 mb-2">
                Пароль
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-transparent transition-all pr-12"
                  placeholder="Введите пароль"
                  required
                  maxLength={512}
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((current) => !current)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 bg-slate-900 text-white font-medium rounded-lg hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Входим…' : 'Войти'}
            </button>
          </form>

          {locked && (
            <button
              type="button"
              disabled={loading}
              className="mt-4 w-full rounded-lg border border-slate-200 px-4 py-3 text-sm hover:bg-slate-50 disabled:opacity-50"
              onClick={switchUser}
            >
              Сменить пользователя
            </button>
          )}

          <ExternalAuthPanel
            disabled={loading}
            onPendingApproval={onPendingApproval}
            onInactive={setError}
            onError={setError}
          />

          {onShowRegister && (
            <div className="mt-6 text-center">
              <button
                onClick={onShowRegister}
                className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 transition-colors"
              >
                <UserPlus className="w-4 h-4" />
                <span>
                  Нет аккаунта? <span className="font-medium">Зарегистрироваться</span>
                </span>
              </button>
            </div>
          )}
        </div>

        <div className="mt-6 text-center text-sm text-slate-600">
          <p>crm.elitpravo.com</p>
        </div>
      </div>
    </div>
  );
};
