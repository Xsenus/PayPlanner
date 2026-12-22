export interface CourtTaskRules {
  version: string;
  preparationEnabled: boolean;
  preparationDays: number;
  attendanceEnabled: boolean;
  compactHearingTitles: boolean;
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
  assigneeUserId?: number;
  rememberAssignee?: boolean;
  expectedDefaultId?: number | null;
}

export interface HearingTaskRow extends Pick<HearingTaskDecision, 'key' | 'hearingAt' | 'dueAt'> {
  assigneeName?: string | null;
  assignmentVersion?: string | null;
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
  canSetDefault?: boolean;
  canAssignOnCreate?: boolean;
  defaultAssigneeId?: number | null;
  defaultAssigneeName?: string | null;
  caseId: number;
  items: HearingTaskRow[];
  showHearingWizard: boolean;
  suggestHigherCourt: boolean;
}
