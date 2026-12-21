export interface CourtSchedulerStatus {
  state: 'background-off' | 'disabled' | 'feature-off' | 'running' | 'unavailable' | 'failed' | 'no-admin' | 'scheduled';
  intervalMinutes: number;
  batchSize: number;
  nextBatchAt: string | null;
  runningSince: string | null;
}

export interface CourtMonitoringStatus {
  caseId: number;
  monitoringEnabled: boolean;
  canManage: boolean;
  sourceState: 'not-open' | 'pretrial' | 'unbound' | 'unsupported' | 'ready';
  scheduler: CourtSchedulerStatus;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  failureStartedAt: string | null;
  hasError: boolean;
  myNotifications24Hours: number;
  myErrorNotifications24Hours: number;
}

export interface CourtSchedulerOverview {
  scheduler: CourtSchedulerStatus;
  totals: {
    monitoringEnabled: number;
    paused: number;
    sourceErrors: number;
    stalled: number;
    notifications24Hours: number;
    errorNotifications24Hours: number;
    pendingNotifications: number;
    blockedNotifications: number;
    lastBatch: {
      startedAt: string;
      successful: number;
      sourceErrors: number;
      skipped: number;
      linkedSuccessful: number;
      linkedFailed: number;
    } | null;
  } | null;
}
