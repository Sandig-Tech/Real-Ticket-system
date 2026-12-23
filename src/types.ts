import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'manager' | 'staff';

export type TicketStatus = 'not_started' | 'working' | 'review' | 'completed' | 'cancelled';
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent';
export type ReminderChannel = 'email' | 'sms';
export type ReminderDeliveryStatus = 'sent' | 'started' | 'submitted' | 'approved' | 'cancelled';
export type AutoAssignMode = 'same_member' | 'handoff';
export type AdvanceOnMode = 'submit' | 'approve';
export type GoalStatus = 'draft' | 'active' | 'completed' | 'cancelled';
export type PhaseStatus = 'locked' | 'not_started' | 'working' | 'review' | 'completed' | 'cancelled';
export type AnnouncementPriority = 'normal' | 'important' | 'urgent';
export type ResourceCategory = 'guide' | 'template' | 'tool' | 'policy';

export type TicketActivityAction =
  | 'created'
  | 'confirmed_start'
  | 'submitted_review'
  | 'approved'
  | 'revised'
  | 'cancelled'
  | 'reopened'
  | 'edited'
  | 'reminded'
  | 'nudged'
  | 'phase_advanced';

export type AppTab =
  | 'dashboard'
  | 'tickets'
  | 'goals'
  | 'reminders'
  | 'team'
  | 'announcements'
  | 'resources';

// Validation constants mirrored verbatim from firebase-blueprint.json
export const MAX_LEN = {
  NAME: 100,
  DEPT_NAME: 80,
  DEPT_DESC: 300,
  TITLE: 140,
  CODE: 32,
  PHASE_CODE: 20,
  INSTRUCTIONS: 3000,
  PHASE_INSTRUCTIONS: 2000,
  OBJECTIVE: 1500,
  ANNOUNCEMENT_BODY: 3000,
  RESOURCE_DESC: 500,
  URL: 500,
  GMAIL: 160,
  SMS: 40,
  JOB_TITLE: 100,
  REVIEW_NOTE: 1000,
  COMPLETION_NOTE: 1000,
  COMMENT: 1500,
  SUBTASK_TITLE: 200,
  ACTIVITY_DETAIL: 500,
  BROADCAST_SUMMARY: 200,
  TEMPLATE_NAME: 100,
  TEMPLATE_DESC: 500,
  SUBJECT: 200,
  MESSAGE_BODY: 3000,
  ID: 128,
} as const;

export const URL_REGEX = /^https?:\/\/.+/;
export const TOKEN_REGEX = /^[a-zA-Z0-9_-]+$/;

export interface UserProfile {
  uid: string;
  orgId: 'main';
  displayName: string;
  role: UserRole;
  departmentId: string;
  jobTitle: string;
  employeeId: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PrivateContact {
  gmail: string;
  smsNumber: string;
  updatedAt?: Timestamp | null;
}

export interface InviteRecord {
  orgId: 'main';
  employeeId: string;
  departmentId: string;
  role: UserRole;
  jobTitle: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Department {
  id: string;
  orgId: 'main';
  name: string;
  description: string;
  leadEmployeeId: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Employee {
  id: string;
  orgId: 'main';
  name: string;
  role: UserRole;
  departmentId: string;
  jobTitle: string;
  active: boolean;
  linkedUid: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  gmail?: string;
  smsNumber?: string;
}

export interface Ticket {
  id: string;
  orgId: 'main';
  code: string;
  title: string;
  instructions: string;
  status: TicketStatus;
  priority: TicketPriority;
  departmentId: string;
  assigneeId: string;
  assigneeName: string;
  assigneeUid: string;
  deadline: string;
  goalId: string;
  phaseId: string;
  phaseLabel: string;
  confirmToken: string;
  receivedConfirmedAt: string;
  trackingStartedAt: string;
  workSubmittedAt: string;
  completedAt: string;
  elapsedSeconds: number;
  reviewNote: string;
  proofUrl?: string;
  completionNote?: string;
  subtaskTotal?: number;
  subtaskDone?: number;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface TicketActivity {
  id: string;
  orgId: 'main';
  ticketId: string;
  action: TicketActivityAction;
  actorName: string;
  actorUid: string;
  detail: string;
  createdAt?: Timestamp | null;
}

export interface TicketComment {
  id: string;
  orgId: 'main';
  ticketId: string;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  body: string;
  createdAt?: Timestamp | null;
}

export interface TicketSubtask {
  id: string;
  orgId: 'main';
  ticketId: string;
  title: string;
  done: boolean;
  order: number;
  doneByName: string;
  doneAt: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Reminder {
  id: string;
  orgId: 'main';
  ticketId: string;
  ticketCode: string;
  ticketTitle: string;
  instructions: string;
  deadline: string;
  phaseLabel: string;
  recipientId: string;
  recipientName: string;
  recipientUid: string;
  recipientTarget: string;
  channel: ReminderChannel;
  subject: string;
  messageBody: string;
  confirmToken: string;
  deliveryStatus: ReminderDeliveryStatus;
  startedAt: string;
  submittedAt: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ReminderRules {
  unconfirmedAfterHours: number;
  dueSoonBeforeHours: number;
  updatedBy?: string;
  updatedAt?: Timestamp | null;
}

export interface Goal {
  id: string;
  orgId: 'main';
  title: string;
  objective: string;
  departmentId: string;
  autoAssignMode: AutoAssignMode;
  advanceOn: AdvanceOnMode;
  status: GoalStatus;
  totalPhases: number;
  completedPhases: number;
  currentPhaseLabel: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface GoalPhase {
  id: string;
  orgId: 'main';
  goalId: string;
  order: number;
  code: string;
  title: string;
  instructions: string;
  departmentId: string;
  assignedEmployeeId: string;
  assignedEmployeeName: string;
  assignedUid: string;
  deadlineDays: number;
  status: PhaseStatus;
  ticketId: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface GoalTemplatePhase {
  code: string;
  title: string;
  instructions: string;
  deadlineDays: number;
}

export interface GoalTemplate {
  id: string;
  orgId: 'main';
  name: string;
  description: string;
  autoAssignMode: AutoAssignMode;
  advanceOn: AdvanceOnMode;
  phases: GoalTemplatePhase[];
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Announcement {
  id: string;
  orgId: 'main';
  title: string;
  body: string;
  departmentId: string;
  priority: AnnouncementPriority;
  pinned: boolean;
  requireAck?: boolean;
  broadcastedAt?: string;
  broadcastSummary?: string;
  authorName: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface AnnouncementAck {
  id: string;
  orgId: 'main';
  announcementId: string;
  uid: string;
  displayName: string;
  employeeId: string;
  acknowledgedAt?: Timestamp | null;
}

export interface ResourceItem {
  id: string;
  orgId: 'main';
  title: string;
  description: string;
  url: string;
  category: ResourceCategory;
  departmentId: string;
  createdBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ToastMessage {
  id: string;
  tone: 'success' | 'info' | 'error';
  text: string;
}
