/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { authService, captureAuthSessionIdentity, isAuthSessionIdentityCurrent, getAuthOperationEpoch, isSecondFactorChallenge, type AuthSessionIdentity, type User } from '../services/authService';
import { dueLock, readSessionRules, sessionDenied, watchSession, type SessionLockReason, type SessionRules } from '../components/Auth/sessionSecurity';
import { AUTH_SESSION_EXPIRED_EVENT, apiService } from '../services/api';
import { API_BASE_URL } from '../services/apiBaseUrl';
import { createPinInvoice, readPinInvoiceMode, type PinInvoice, type SuspendedInvoice } from '../utils/pinInvoice';
import { bindPaymentCreateOwner } from '../services/paymentCreateAttempts';
import {
  activateOfflineCalendarUser,
  clearOfflineCalendarCache,
  revokeOfflineCalendarSnapshot,
} from '../services/offlineCalendarStore';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../utils/userNotifications';
import type { UserActivityStatus } from '../types/userActivity';

interface AuthContextType {
  pinInvoice: PinInvoice;
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithToken: (token: string, user?: User | null, provider?: string) => Promise<void>;
  secondFactorExpiresAt: number | null;
  verifySecondFactor: (code: string) => Promise<void>;
  unlock: (pin: string) => Promise<void>;
  requireLogin: () => void;
  lockReason: SessionLockReason | null;
  resumeSession: () => void;
  switchUser: () => void;
  rememberedAccount: boolean;
  signOut: () => Promise<void>;
  isAdmin: () => boolean;
  isManager: () => boolean;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }

  return context;
};

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const userRef = useRef<User | null>(null);
  const roleRefreshPendingRef = useRef(false);
  const signingOutRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [lockReason, setLockReason] = useState<SessionLockReason | null>(null);
  const [rememberedAccount, setRememberedAccount] = useState(false);
  const emailRef = useRef<string | null>(null);
  const [secondFactorExpiresAt, setSecondFactorExpiresAt] = useState<number | null>(null);
  const challengeRef = useRef<{ token: string; provider?: string; epoch: string | null; expires: number } | null>(null);
  const [pinInvoice] = useState(createPinInvoice);
  const pendingPin = useRef<{ invoice?: SuspendedInvoice; credential: NonNullable<ReturnType<typeof authService.suspendForPin>>; rules: SessionRules } | null>(null);
  const stopMonitor = useRef<(() => void) | null>(null);
  const activeSession = useRef<AuthSessionIdentity | null>(null);
  const operation = useRef(0);
  const mounted = useRef(true);
  const assignUser = useCallback((next: User | null) => {
    if (!next) {
      pinInvoice.clear();
      stopMonitor.current?.();
      stopMonitor.current = null;
      activeSession.current = null;
    }
    bindPaymentCreateOwner(next?.id ?? null, API_BASE_URL);
    userRef.current = next;
    roleRefreshPendingRef.current = false;
    setUser(next);
  }, [pinInvoice]);

  const forgetChallenge = useCallback(() => {
    challengeRef.current = null;
    setSecondFactorExpiresAt(null);
  }, []);

  useEffect(() => {
    if (!secondFactorExpiresAt) return;
    const timer = window.setTimeout(() => { challengeRef.current = null; }, Math.max(0, secondFactorExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [secondFactorExpiresAt]);

  const lock = useCallback((reason: SessionLockReason, email = userRef.current?.email, rules?: SessionRules) => {
    const version = ++operation.current;
    forgetChallenge();
    pendingPin.current = null;
    if (reason === 'pin') {
      const credential = rules && dueLock(rules) === 'pin' ? authService.suspendForPin() : null;
      if (credential && rules) {
        pendingPin.current = { credential, rules };
        // A draft must never delay or prevent the lock.
        try { pendingPin.current.invoice = pinInvoice.capture(userRef.current, rules); }
        catch { pendingPin.current.invoice = undefined; }
      } else reason = 'expired';
    }
    emailRef.current = reason === 'expired' || reason === 'pin' || reason === 'hours' ? email ?? null : null;
    setRememberedAccount(!!emailRef.current);
    setLockReason(reason);
    assignUser(null);
    setLoading(false);
    if (reason === 'replaced') return; // Another tab already owns storage.
    if (reason === 'expired' || reason === 'hours') authService.logout();
    const session = captureAuthSessionIdentity();
    void clearOfflineCalendarCache(() => mounted.current && operation.current === version && isAuthSessionIdentityCurrent(session));
  }, [assignUser, forgetChallenge, pinInvoice]);

  const requireLogin = useCallback(() => {
    const pin = pendingPin.current;
    if (!pin) return;
    if (pin.credential.epoch !== getAuthOperationEpoch()) return lock('replaced');
    lock(dueLock(pin.rules) === 'hours' ? 'hours' : 'expired', emailRef.current ?? undefined);
  }, [lock]);

  useEffect(() => {
    const pin = pendingPin.current;
    if (lockReason !== 'pin' || !pin) return;
    const deadline = Math.min(pin.rules.pinDeadline ?? Infinity, pin.rules.hoursEnd ?? Infinity);
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(requireLogin, Math.max(0, Math.min(2_147_483_647, deadline - Date.now())));
    return () => window.clearTimeout(timer);
  }, [lockReason, requireLogin]);

  const activate = useCallback(async (me: User, current: () => boolean, invoice?: SuspendedInvoice) => {
    const session = captureAuthSessionIdentity();
    let rules: SessionRules | null;
    try {
      const data = await apiService.securityCenter.me();
      if (!current()) return false;
      rules = readSessionRules(data, me.id, authService.getSessionId());
    } catch (error) {
      if (current()) lock(sessionDenied(error) ? 'expired' : 'unavailable', me.email);
      return false;
    }
    if (!rules) {
      lock('expired', me.email);
      return false;
    }
    const due = dueLock(rules);
    if (due) {
      lock(due, me.email, rules);
      return false;
    }
    await activateOfflineCalendarUser(me.id, current);
    if (!current()) return false;
    stopMonitor.current?.();
    activeSession.current = session;
    pendingPin.current = null;
    forgetChallenge();
    emailRef.current = null;
    setRememberedAccount(false);
    setLockReason(null);
    pinInvoice.confirm(invoice, me, rules);
    assignUser(me);
    stopMonitor.current = watchSession(rules,
      () => mounted.current && activeSession.current === session && isAuthSessionIdentityCurrent(session),
      (reason, policy) => lock(reason, undefined, policy));
    return current();
  }, [assignUser, forgetChallenge, lock, pinInvoice]);

  const logAuthEvent = (action: string, description: string, status: UserActivityStatus) => {
    void apiService
      .logUserActivity({
        category: 'auth',
        action,
        section: 'auth',
        description,
        status,
      })
      .catch((error) => {
        if (import.meta.env.DEV) {
          console.warn('Не удалось зафиксировать событие авторизации', error);
        }
      });
  };

  const fetchUser = useCallback(async (preserveOnTransientFailure = false, invoice?: SuspendedInvoice) => {
    const version = ++operation.current;
    let session: AuthSessionIdentity;
    try { session = captureAuthSessionIdentity(); }
    catch { if (mounted.current && operation.current === version) setLoading(false); return; }
    const current = () => mounted.current && operation.current === version && isAuthSessionIdentityCurrent(session);
    try {
      if (!authService.isAuthenticated()) { if (current()) assignUser(null); return; }
      const me = await authService.getCurrentUser();
      if (!current()) return;
      const previous = userRef.current;
      if (previous?.id === me.id && previous.role?.id !== me.role?.id) {
        await revokeOfflineCalendarSnapshot(me.id);
        if (!current()) return;
      }
      if (previous?.id === me.id && activeSession.current && isAuthSessionIdentityCurrent(activeSession.current)) {
        await activateOfflineCalendarUser(me.id, current);
        if (current()) assignUser(me);
      } else {
        await activate(me, current, invoice);
      }
    } catch (error) {
      if (!current()) return;
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      const denied = sessionDenied(error) || code === 'UserInactive' || code === 'PendingApproval' || code === 'InvalidCredentials';
      if (preserveOnTransientFailure && !denied) return;
      lock(denied ? 'expired' : 'unavailable');
    } finally { if (mounted.current && operation.current === version) setLoading(false); }
  }, [activate, assignUser, lock]);

  const refreshUser = async () => { await fetchUser(); };

  useEffect(() => {
    mounted.current = true;
    void fetchUser();
    return () => {
      mounted.current = false;
      stopMonitor.current?.();
      activeSession.current = null;
      operation.current += 1;
      bindPaymentCreateOwner(null, API_BASE_URL);
    };
  }, [fetchUser]);

  useEffect(() => {
    const onUserRoleChanged = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as UserNotificationsChangedDetail | null : null;
      if (detail?.source === 'realtime'
        && (detail.reason === 'user-role-changed' || detail.reason === 'reconnected') && userRef.current && !signingOutRef.current) {
        roleRefreshPendingRef.current = true;
        void fetchUser(true);
      }
    };
    const retryPendingRoleRefresh = () => {
      if (roleRefreshPendingRef.current && userRef.current && !signingOutRef.current) void fetchUser(true);
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, onUserRoleChanged);
    window.addEventListener('online', retryPendingRoleRefresh);
    window.addEventListener('focus', retryPendingRoleRefresh);
    return () => {
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, onUserRoleChanged);
      window.removeEventListener('online', retryPendingRoleRefresh);
      window.removeEventListener('focus', retryPendingRoleRefresh);
    };
  }, [fetchUser]);

  useEffect(() => {
    const handleSessionExpired = () => {
      if (pendingPin.current) return requireLogin();
      if (activeSession.current && !isAuthSessionIdentityCurrent(activeSession.current)) return lock('replaced');
      if (userRef.current || authService.isAuthenticated()) lock('expired');
    };
    const handleStorage = () => {
      const pin = pendingPin.current;
      if (pin?.invoice && readPinInvoiceMode(pin.rules.userId) !== 'memory') pin.invoice = undefined;
      if ((activeSession.current && !isAuthSessionIdentityCurrent(activeSession.current))
        || (pendingPin.current && pendingPin.current.credential.epoch !== getAuthOperationEpoch())
        || (challengeRef.current && challengeRef.current.epoch !== getAuthOperationEpoch())) lock('replaced');
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('pageshow', handleStorage);
    window.addEventListener('focus', handleStorage);
    document.addEventListener('visibilitychange', handleStorage);
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('pageshow', handleStorage);
      window.removeEventListener('focus', handleStorage);
      document.removeEventListener('visibilitychange', handleStorage);
      window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    };
  }, [lock, requireLogin]);

  const requestSecondFactor = (token: string, provider?: string) => {
    if (authService.isAuthenticated()) authService.logout();
    assignUser(null);
    const expires = Date.now() + 5 * 60_000;
    challengeRef.current = { token, provider, epoch: getAuthOperationEpoch(), expires };
    setSecondFactorExpiresAt(expires);
    setLoading(false);
  };

  const signIn = async (email: string, password: string) => {
    signingOutRef.current = false;
    const version = ++operation.current;
    bindPaymentCreateOwner(null, API_BASE_URL);
    const pending = authService.login(emailRef.current || email, password);
    const epoch = getAuthOperationEpoch();
    const current = () => mounted.current && operation.current === version && getAuthOperationEpoch() === epoch;
    try {
      const resp = await pending;
      if (!current()) return;
      if (isSecondFactorChallenge(resp.token)) return requestSecondFactor(resp.token);
      const session = captureAuthSessionIdentity();
      const same = () => current() && isAuthSessionIdentityCurrent(session);
      const resolvedUser = resp.user ?? (await authService.getCurrentUser());
      if (!same()) return;
      if (!await activate(resolvedUser, same)) return;
      logAuthEvent('login', `Вход пользователя ${resolvedUser.email}`, 'Success');
    } catch (error) {
      if (!current()) return;
      if (!authService.isAuthenticated()) throw error;
      lock(sessionDenied(error) ? 'expired' : 'unavailable');
    }
    finally { if (mounted.current && operation.current === version) setLoading(false); }
  };

  const signInWithToken = async (token: string, nextUser?: User | null, provider?: string) => {
    signingOutRef.current = false;
    const version = ++operation.current;
    bindPaymentCreateOwner(null, API_BASE_URL);
    if (isSecondFactorChallenge(token)) return requestSecondFactor(token, provider);
    const pending = authService.completeSignIn(token, nextUser);
    const session = captureAuthSessionIdentity();
    const current = () => mounted.current && operation.current === version && isAuthSessionIdentityCurrent(session);
    try {
      const resolvedUser = await pending;
      if (!current()) return;
      if (!await activate(resolvedUser, current)) return;
      logAuthEvent('login', `Вход пользователя ${resolvedUser.email}${provider ? ` (${provider})` : ''}`, 'Success');
    } catch (error) {
      if (!current()) return;
      if (!authService.isAuthenticated()) throw error;
      lock(sessionDenied(error) ? 'expired' : 'unavailable');
    }
    finally { if (mounted.current && operation.current === version) setLoading(false); }
  };

  const verifySecondFactor = async (code: string) => {
    const challenge = challengeRef.current;
    if (!challenge || challenge.epoch !== getAuthOperationEpoch() || challenge.expires <= Date.now())
      throw new Error('Время подтверждения истекло. Войдите заново.');
    const result = await authService.verifySecondFactor(challenge.token, code);
    if (!mounted.current || challengeRef.current !== challenge || challenge.epoch !== getAuthOperationEpoch()) return;
    await signInWithToken(result.token, result.user, challenge.provider);
  };

  const switchUser = () => {
    operation.current += 1;
    pendingPin.current = null;
    if (lockReason === 'unavailable') authService.logout();
    forgetChallenge();
    emailRef.current = null;
    setRememberedAccount(false);
    setLockReason(null);
    setLoading(false);
  };

  const unlock = async (pin: string) => {
    const pending = pendingPin.current;
    if (!pending || dueLock(pending.rules) !== 'pin') return requireLogin();
    if (!/^\d{6,12}$/.test(pin)) throw new Error('Введите PIN из 6–12 цифр.');
    const current = () => mounted.current && pendingPin.current === pending;
    try {
      const confirmed = await pending.credential.verify(pin);
      if (!current()) return;
      const rules = readSessionRules(confirmed.rules, pending.rules.userId, pending.rules.sessionId);
      if (!rules || dueLock(rules) || dueLock(pending.rules) !== 'pin') return requireLogin();
      confirmed.restore();
      pendingPin.current = null;
      setLoading(true);
      await fetchUser(false, pending.invoice);
    } catch (error) {
      if (!current()) return;
      if (sessionDenied(error) || pending.credential.epoch !== getAuthOperationEpoch()) return requireLogin();
      throw error;
    }
  };

  const resumeSession = () => {
    if (loading) return;
    if (!authService.isAuthenticated()) return switchUser();
    setLoading(true);
    void fetchUser();
  };

  const signOut = async () => {
    signingOutRef.current = true;
    const version = ++operation.current;
    const session = captureAuthSessionIdentity();
    const current = () => mounted.current && operation.current === version && isAuthSessionIdentityCurrent(session);
    bindPaymentCreateOwner(null, API_BASE_URL);
    try { await authService.revokeSessions(); }
    catch (error) { if (current() && import.meta.env.DEV) console.warn('Не удалось отозвать серверные сессии перед выходом', error); }
    if (!current()) return;
    await clearOfflineCalendarCache(current);
    if (!current()) return;
    authService.logout();
    assignUser(null);
  };

  const isAdmin = () => (user?.role?.name ?? '').toLowerCase() === 'admin';
  const isManager = () => {
    const roleName = (user?.role?.name ?? '').toLowerCase();
    return roleName === 'manager' || roleName === 'admin';
  };

  const value: AuthContextType = {
    pinInvoice,
    user,
    loading,
    signIn,
    signInWithToken,
    secondFactorExpiresAt,
    verifySecondFactor,
    unlock,
    requireLogin,
    lockReason,
    switchUser,
    resumeSession,
    rememberedAccount,
    signOut,
    isAdmin,
    isManager,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
