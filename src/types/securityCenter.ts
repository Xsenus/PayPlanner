export interface PersonalSecuritySettings {
  idleMinutes: number;
  dailyReauth: boolean;
  notifyNewDevice: boolean;
  notifySwitch: boolean;
  trustedOnly: boolean;
  singleSession: boolean;
  restrictHours: boolean;
  accessStart: number;
  accessEnd: number;
}

export interface SecurityPolicy {
  retentionDays: number;
  workStart: number;
  workEnd: number;
  alertAdmins: boolean;
}

export interface SecurityMe extends PersonalSecuritySettings, SecurityPolicy {
  userId: number;
  admin: boolean;
  totpEnabled: boolean;
  pinEnabled: boolean;
  pinUntil?: string | null;
  timeZone: string;
  hoursEndAt?: string | null;
  enforcedTotp: boolean;
  enforcedTrustedOnly: boolean;
  enforcedSingleSession: boolean;
  lockedAt?: string | null;
  currentDeviceId?: string | null;
  currentSessionId?: string | null;
}

export interface SecuritySummary {
  activeSessions: number;
  activeUsers: number;
  devices: number;
  unreviewed: number;
  failedLogins: number;
  logins: number;
  switches: number;
}

export interface SecurityUserPolicy {
  requireTotp: boolean;
  trustedOnly: boolean;
  singleSession: boolean;
}

export interface SecurityUser extends SecurityUserPolicy {
  id: number;
  name: string;
  totpEnabled: boolean;
}

export interface SecurityEvent {
  id: number;
  at: string;
  kind: string;
  userId?: number | null;
  userName?: string | null;
  deviceId?: string | null;
  deviceName?: string | null;
  sessionId?: string | null;
  ip?: string | null;
  browser?: string | null;
  detail?: string | null;
  alert: boolean;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  comment?: string | null;
  muted?: boolean;
}

export interface SecuritySession {
  id: string;
  userId: number;
  userName: string;
  deviceId: string;
  deviceName: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt?: string | null;
  reason?: string | null;
  ip?: string | null;
  browser: string;
  active: boolean;
}

export interface SecurityDeviceSettings {
  userId: number;
  name: string;
  trusted: boolean;
  blocked: boolean;
}

export interface SecurityDevice extends SecurityDeviceSettings {
  id: string;
  userName: string;
  firstSeenAt: string;
  lastSeenAt: string;
  ip?: string | null;
  browser: string;
}

export interface SecurityQuery {
  userId?: number;
  deviceId?: string;
  sessionId?: string;
  from?: string;
  to?: string;
  kind?: string;
  alertsOnly?: boolean;
  activeOnly?: boolean;
  page: number;
  pageSize: number;
}

export interface SecurityPage<T> {
  total: number;
  items: T[];
}
