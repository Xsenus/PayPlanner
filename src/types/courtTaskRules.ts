export interface CourtTaskRules {
  version: string;
  preparationEnabled: boolean;
  preparationDays: number;
  attendanceEnabled: boolean;
  deadlinesEnabled: boolean;
  appealsEnabled: boolean;
  appealFollowupDays: number;
  writsEnabled: boolean;
  writObtainDays: number;
  writSubmitDays: number;
  otherEnabled: boolean;
  showHearingWizard: boolean;
  suggestHigherCourt: boolean;
  syncLinkedInstances: boolean;
  protectScheduledHearings: boolean;
}

export interface HearingTaskDecision {
  key: string;
  hearingAt: string;
  dueAt: string;
  taskId?: number;
  taskVersion?: string;
}

export interface HearingTaskRow extends Omit<HearingTaskDecision, 'taskId' | 'taskVersion'> {
  kind: 'preparation' | 'attendance';
  allDay: boolean;
  sourceTitle: string;
  courtCaseNumber: string | null;
  courtInstance: string | null;
  status: 'missing' | 'existing' | 'cancelled' | 'done' | 'mismatch';
  taskId: number | null;
  canCreate: boolean;
  candidates: Array<{ id: number; title: string; dueAt: string; version: string }>;
}

export interface HearingTaskReview {
  caseId: number;
  items: HearingTaskRow[];
  showHearingWizard: boolean;
  suggestHigherCourt: boolean;
}
