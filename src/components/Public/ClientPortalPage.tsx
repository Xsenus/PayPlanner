import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Briefcase, Loader2, LogOut, MessageSquare, Search, ShieldCheck, UserRound } from 'lucide-react';

import {
  apiService,
  type ClientPortalCase,
  type ClientPortalHome,
  type ClientPortalLoginPreview,
  type ClientPortalProfile,
} from '../../services/api';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { getClientPortalChallengeId } from '../../utils/clientPortalRoute';
import { formatMediumRussianDate } from '../../utils/dateUtils';
import { ClientPortalCaseDetails } from './ClientPortalCaseDetails';

function readLoginToken(challengeId: string) {
  const key = `pp:client-portal:${challengeId}`;
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')?.trim();
  if (fromHash) {
    sessionStorage.setItem(key, fromHash);
    window.history.replaceState(null, '', window.location.pathname);
    return fromHash;
  }
  return sessionStorage.getItem(key) ?? '';
}

export function ClientPortalPage() {
  const challengeId = useMemo(() => getClientPortalChallengeId(), []);
  const [token] = useState(() => readLoginToken(challengeId));
  const [preview, setPreview] = useState<ClientPortalLoginPreview | null>(null);
  const [home, setHome] = useState<ClientPortalHome | null>(null);
  const [selectedCase, setSelectedCase] = useState<ClientPortalCase | null>(null);
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({ search: '', status: '' });
  const [profile, setProfile] = useState<ClientPortalProfile | null>(null);
  const [downloadingDocumentId, setDownloadingDocumentId] = useState<string | null>(null);
  const [maxLinking, setMaxLinking] = useState(false);
  const sessionGeneration = useRef(0);
  const homeRequest = useRef(0);
  const caseRequest = useRef(0);

  const clearSession = useCallback((message: string) => {
    sessionGeneration.current++;
    setHome(null);
    setSelectedCase(null);
    setProfile(null);
    setPreview(null);
    setOtp('');
    setLoading(false);
    setDownloadingDocumentId(null);
    setMaxLinking(false);
    setError(message);
  }, []);

  const handleSessionFailure = useCallback((cause: unknown) => {
    if (!isHttpErrorStatus(cause, 401)) return false;
    clearSession('Сессия завершилась. Войдите в кабинет ещё раз.');
    return true;
  }, [clearSession]);

  const loadHome = useCallback(async (nextSearch = '', nextStatus = '', page = 1) => {
    const generation = sessionGeneration.current;
    const request = ++homeRequest.current;
    const isCurrent = () => generation === sessionGeneration.current && request === homeRequest.current;
    caseRequest.current++;
    setSelectedCase(null);
    setLoading(true);
    setError(null);
    try {
      let nextHome = await apiService.getClientPortalHome(page, 20, nextSearch, nextStatus);
      if (!isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(nextHome.total / nextHome.pageSize));
      if (page > lastPage) {
        nextHome = await apiService.getClientPortalHome(lastPage, 20, nextSearch, nextStatus);
        if (!isCurrent()) return;
      }
      setHome(nextHome);
      setAppliedFilters({ search: nextSearch, status: nextStatus });
      setPreview(null);
      window.history.replaceState(null, '', '/portal');
    } catch (err) {
      if (!isCurrent() || handleSessionFailure(err)) return;
      if (isHttpErrorStatus(err, 403) || isHttpErrorStatus(err, 404)) {
        clearSession('Клиентский кабинет недоступен.');
        return;
      }
      setError(extractDisplayErrorMessage(err, 'Войдите по ссылке из письма.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [clearSession, handleSessionFailure]);

  useEffect(() => {
    document.title = 'Клиентский кабинет';
    if (challengeId && token) {
      apiService.previewClientPortalLogin(challengeId, token)
        .then(setPreview)
        .catch((err) => setError(extractDisplayErrorMessage(err, 'Ссылка недействительна или больше недоступна.')))
        .finally(() => setLoading(false));
      return;
    }
    void loadHome();
  }, [challengeId, loadHome, token]);

  const verify = async () => {
    if (!/^\d{6}$/.test(otp)) {
      setError('Введите шестизначный код из письма.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiService.verifyClientPortalLogin(challengeId, token, otp);
      sessionStorage.removeItem(`pp:client-portal:${challengeId}`);
      await loadHome();
    } catch (err) {
      setError(extractDisplayErrorMessage(err, 'Не удалось подтвердить вход.'));
    } finally {
      setSubmitting(false);
    }
  };

  const openCase = async (publicId: string) => {
    const generation = sessionGeneration.current;
    const request = ++caseRequest.current;
    const isCurrent = () => generation === sessionGeneration.current && request === caseRequest.current;
    setSelectedCase(null);
    setError(null);
    try {
      const details = await apiService.getClientPortalCase(publicId);
      if (isCurrent()) setSelectedCase(details);
    } catch (err) {
      if (!isCurrent() || handleSessionFailure(err)) return;
      if (isHttpErrorStatus(err, 403) || isHttpErrorStatus(err, 404)) {
        setHome((current) => current && {
          ...current,
          items: current.items.filter((item) => item.publicId !== publicId),
          upcomingActions: current.upcomingActions?.filter((item) => item.casePublicId !== publicId),
        });
      }
      setError(extractDisplayErrorMessage(err, 'Дело недоступно.'));
    }
  };

  const downloadDocument = async (publicId: string, fileName: string) => {
    const generation = sessionGeneration.current;
    setDownloadingDocumentId(publicId);
    setError(null);
    try {
      const grant = await apiService.createClientPortalDocumentGrant(publicId);
      if (generation !== sessionGeneration.current) return;
      const blob = await apiService.downloadClientPortalDocument(publicId, grant.grantToken);
      if (generation !== sessionGeneration.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noreferrer';
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (generation !== sessionGeneration.current || handleSessionFailure(err)) return;
      if (isHttpErrorStatus(err, 403) || isHttpErrorStatus(err, 404)) {
        setSelectedCase((current) => current && {
          ...current,
          documents: current.documents.filter((document) => document.publicId !== publicId),
        });
      }
      setError(extractDisplayErrorMessage(err, 'Не удалось скачать документ.'));
    } finally {
      if (generation === sessionGeneration.current) setDownloadingDocumentId(null);
    }
  };

  const toggleProfile = async () => {
    if (profile) {
      setProfile(null);
      return;
    }
    const generation = sessionGeneration.current;
    try {
      const result = await apiService.getClientPortalProfile();
      if (generation === sessionGeneration.current) setProfile(result);
    } catch (err) {
      if (generation !== sessionGeneration.current || handleSessionFailure(err)) return;
      setError(extractDisplayErrorMessage(err, 'Не удалось открыть профиль.'));
    }
  };

  const connectMax = async () => {
    const generation = sessionGeneration.current;
    setMaxLinking(true);
    setError(null);
    try {
      const link = await apiService.createClientPortalMaxLink();
      if (generation !== sessionGeneration.current) return;
      if (!link.deepLinkUrl) throw new Error('Ссылка MAX временно недоступна.');
      window.open(link.deepLinkUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      if (generation !== sessionGeneration.current || handleSessionFailure(err)) return;
      setError(extractDisplayErrorMessage(err, 'Не удалось начать подключение MAX.'));
    } finally {
      if (generation === sessionGeneration.current) setMaxLinking(false);
    }
  };

  const logout = async (all = false) => {
    const generation = sessionGeneration.current;
    try {
      await (all ? apiService.logoutClientPortal(true) : apiService.logoutClientPortal());
      if (generation === sessionGeneration.current) {
        clearSession('Вы вышли из клиентского кабинета. Для входа откройте приглашение.');
      }
    } catch (err) {
      if (generation !== sessionGeneration.current || handleSessionFailure(err)) return;
      setError(extractDisplayErrorMessage(err, 'Не удалось завершить сессию. Повторите выход.'));
    }
  };

  if (!home && loading) {
    return <main className="grid min-h-screen place-items-center bg-slate-50" aria-busy="true"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></main>;
  }

  if (preview) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <ShieldCheck className="h-10 w-10 text-blue-600" />
          <h1 className="mt-3 text-xl font-semibold text-slate-950">Вход в клиентский кабинет</h1>
          <p className="mt-1 text-sm text-slate-600">{preview.displayName} · код отправлен на {preview.emailHint}</p>
          <label className="mt-5 block text-sm font-medium text-slate-700">Код из письма</label>
          <input
            value={otp}
            onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 text-center text-xl tracking-[0.35em] outline-none focus:border-blue-500"
          />
          {error ? <p className="mt-3 text-sm text-rose-600">{error}</p> : null}
          <button type="button" disabled={submitting} onClick={() => void verify()} className="mt-4 w-full rounded-xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
            {submitting ? 'Проверяем…' : 'Войти'}
          </button>
        </section>
      </main>
    );
  }

  if (!home) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <section className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <ShieldCheck className="mx-auto h-10 w-10 text-rose-500" />
          <h1 className="mt-3 text-xl font-semibold">Кабинет недоступен</h1>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
        </section>
      </main>
    );
  }

  const pageCount = Math.max(1, Math.ceil(home.total / home.pageSize));
  const displayedStatuses = [...new Set([status, ...home.items.map((item) => item.status)].filter(Boolean))];

  return (
    <main className="min-h-screen bg-slate-50 px-3 py-4 sm:px-5">
      <div className="mx-auto max-w-6xl space-y-3">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div><div className="text-xs font-semibold uppercase tracking-[0.14em] text-blue-600">ЭлитПраво CRM</div><h1 className="text-xl font-semibold text-slate-950">Клиентский кабинет</h1><p className="text-sm text-slate-500">{home.displayName}</p></div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void toggleProfile()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"><UserRound className="h-4 w-4" /> Профиль</button>
            <button type="button" onClick={() => void logout()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"><LogOut className="h-4 w-4" /> Выйти</button>
          </div>
        </header>
        {profile ? (
          <section className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 text-sm text-slate-700">
            <div className="font-semibold text-slate-900">{profile.displayName}</div>
            <div className="mt-1">{profile.email} · {profile.accountType === 'representative' ? 'представитель' : 'клиент'}</div>
          <div className="mt-1 text-xs text-slate-500">Доступно дел: {profile.activeCaseCount} · активных входов: {profile.activeSessionCount}</div>
          {profile.securityNotificationsEnabled ? <div className="mt-1 text-xs text-emerald-700">Уведомления безопасности о новых входах включены.</div> : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={maxLinking} onClick={() => void connectMax()} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-white px-3 py-2 text-xs font-semibold text-violet-700 disabled:opacity-60"><MessageSquare className="h-3.5 w-3.5" />{maxLinking ? 'Открываем…' : 'Подключить MAX'}</button>
              <button type="button" onClick={() => void logout(true)} className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700">Выйти на всех устройствах</button>
            </div>
          </section>
        ) : null}
        {home.upcomingActions?.length ? (
          <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
            <h2 className="text-sm font-semibold text-slate-900">Ближайшие сроки</h2>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              {home.upcomingActions.map((item) => (
                <button key={`${item.casePublicId}-${item.dueAt}-${item.title}`} type="button" disabled={loading} onClick={() => void openCase(item.casePublicId)} className="rounded-xl bg-white p-3 text-left text-sm shadow-sm">
                  <span className="font-semibold text-slate-900">{formatMediumRussianDate(item.dueAt)} · {item.title}</span>
                  <span className="mt-1 block text-xs text-slate-500">{item.caseTitle}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
        {error ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}
        <div className="grid gap-3 lg:grid-cols-[320px_1fr]">
          <section aria-busy={loading} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
            <h2 className="px-1 text-sm font-semibold text-slate-900">Доступные дела</h2>
            <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void loadHome(search, status); }}>
              <label className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input aria-label="Поиск дел" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Название или номер" maxLength={100} className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm" />
              </label>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <select aria-label="Статус дела" value={status} onChange={(event) => setStatus(event.target.value)} className="h-9 rounded-lg border border-slate-200 px-2 text-sm">
                  <option value="">Все статусы</option>
                  {displayedStatuses.map((itemStatus) => <option key={itemStatus} value={itemStatus}>{itemStatus}</option>)}
                </select>
                <button type="submit" className="rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white">Найти</button>
              </div>
            </form>
            {home.items.length === 0 ? <p className="p-3 text-sm text-slate-500">
              {appliedFilters.search || appliedFilters.status ? 'По заданным условиям дела не найдены.' : 'Администратор пока не открыл ни одного дела.'}
            </p> : home.items.map((item) => (
              <button key={item.publicId} type="button" disabled={loading} onClick={() => void openCase(item.publicId)} className="w-full rounded-xl border border-slate-200 p-3 text-left hover:border-blue-300 hover:bg-blue-50">
                <div className="font-semibold text-slate-900">{item.title}</div>
                <div className="mt-1 text-xs text-slate-500">{item.caseNumber || item.caseType || 'Дело'}</div>
              </button>
            ))}
            {pageCount > 1 ? (
              <nav aria-label="Страницы дел" className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm">
                <button type="button" disabled={loading || home.page <= 1} onClick={() => void loadHome(appliedFilters.search, appliedFilters.status, home.page - 1)} className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Предыдущая страница</button>
                <span role="status">Страница {home.page} из {pageCount}</span>
                <button type="button" disabled={loading || home.page >= pageCount} onClick={() => void loadHome(appliedFilters.search, appliedFilters.status, home.page + 1)} className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Следующая страница</button>
              </nav>
            ) : null}
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            {!selectedCase ? <div className="grid min-h-64 place-items-center text-center text-slate-500"><div><Briefcase className="mx-auto h-9 w-9" /><p className="mt-2 text-sm">Выберите дело слева.</p></div></div> : (
              <ClientPortalCaseDetails details={selectedCase} onDownload={(id, name) => void downloadDocument(id, name)} downloadingDocumentId={downloadingDocumentId} />
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
