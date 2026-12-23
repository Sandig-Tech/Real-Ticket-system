import type {
  AnnouncementPriority,
  Employee,
  PhaseStatus,
  ReminderDeliveryStatus,
  ReminderRules,
  ResourceCategory,
  Ticket,
  TicketActivityAction,
  TicketPriority,
  TicketStatus,
} from '../types';

export function emailToKey(email: string): string {
  return email.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

export function generateId(prefix = ''): string {
  const random = crypto.getRandomValues(new Uint8Array(8));
  const hex = Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('');
  return prefix ? `${prefix}_${hex}` : hex;
}

export function generateToken(): string {
  const random = crypto.getRandomValues(new Uint8Array(12));
  return 'cf_' + Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateTicketCode(): string {
  const n = Math.floor(100 + Math.random() * 900);
  return `TK-${n}`;
}

export function clip(val: string | undefined | null, maxLen: number): string {
  return (val ?? '').trim().slice(0, maxLen);
}

export function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + Math.max(1, days));
  d.setHours(17, 0, 0, 0);
  return d.toISOString();
}

export function toDateTimeLocalValue(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDateTimeLocalValue(val: string): string {
  if (!val) return '';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return 'No deadline';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function isOverdue(deadlineIso: string, status: TicketStatus): boolean {
  if (!deadlineIso || status === 'completed' || status === 'cancelled') return false;
  const t = new Date(deadlineIso).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

export interface NudgeReason {
  type: 'overdue' | 'due_soon' | 'unconfirmed';
  label: string;
  severity: number;
}

export function computeTicketNudgeReason(
  ticket: Ticket,
  rules: ReminderRules,
  nowMs: number
): NudgeReason | null {
  if (ticket.status === 'completed' || ticket.status === 'cancelled' || ticket.status === 'review') {
    return null;
  }

  // 1. Overdue check
  if (ticket.deadline) {
    const dueMs = new Date(ticket.deadline).getTime();
    if (!Number.isNaN(dueMs)) {
      const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);
      if (diffHours < 0) {
        const hrsLate = Math.max(1, Math.round(Math.abs(diffHours)));
        return {
          type: 'overdue',
          label: hrsLate >= 24 ? `Overdue ${Math.round(hrsLate / 24)}d` : `Overdue ${hrsLate}h`,
          severity: 3,
        };
      }
      if (diffHours <= rules.dueSoonBeforeHours) {
        return {
          type: 'due_soon',
          label: `Due in ${Math.max(1, Math.round(diffHours))}h`,
          severity: 2,
        };
      }
    }
  }

  // 2. Unconfirmed receipt check
  if (ticket.status === 'not_started') {
    const createdMs = ticket.createdAt?.toMillis?.() ?? 0;
    if (createdMs > 0) {
      const waitingHours = (nowMs - createdMs) / (1000 * 60 * 60);
      if (waitingHours >= rules.unconfirmedAfterHours) {
        return {
          type: 'unconfirmed',
          label: `Unconfirmed ${Math.round(waitingHours)}h`,
          severity: 1,
        };
      }
    }
  }

  return null;
}

export function computeLiveElapsedSeconds(
  baseSeconds: number,
  trackingStartedAt: string,
  status: TicketStatus,
  nowMs: number
): number {
  const safeBase = Math.max(0, Math.floor(baseSeconds || 0));
  if (status !== 'working' || !trackingStartedAt) return safeBase;
  const startMs = new Date(trackingStartedAt).getTime();
  if (Number.isNaN(startMs)) return safeBase;
  const delta = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  return safeBase + delta;
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (v: number) => String(v).padStart(2, '0');
  if (hrs > 0) return `${hrs}h ${pad(mins)}m ${pad(secs)}s`;
  return `${pad(mins)}m ${pad(secs)}s`;
}

export function formatShortDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s === 0) return '—';
  if (s < 60) return '<1m';
  const days = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return hrs > 0 ? `${days}d ${hrs}h` : `${days}d`;
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return `${mins}m`;
}

export interface EmployeeWorkloadMetrics {
  employee: Employee;
  active: number;
  notStarted: number;
  working: number;
  review: number;
  completed: number;
  overdue: number;
  avgTurnaroundSeconds: number;
  totalTrackedSeconds: number;
}

export function computeEmployeeMetrics(
  employees: Employee[],
  tickets: Ticket[],
  nowMs: number
): EmployeeWorkloadMetrics[] {
  return employees.map((employee) => {
    const owned = tickets.filter((t) => t.assigneeId === employee.id);
    let notStarted = 0;
    let working = 0;
    let review = 0;
    let completed = 0;
    let overdue = 0;
    let totalTrackedSeconds = 0;
    const turnarounds: number[] = [];

    for (const t of owned) {
      if (t.status === 'not_started') notStarted += 1;
      else if (t.status === 'working') working += 1;
      else if (t.status === 'review') review += 1;
      else if (t.status === 'completed') completed += 1;

      if (isOverdue(t.deadline, t.status)) overdue += 1;
      totalTrackedSeconds += computeLiveElapsedSeconds(
        t.elapsedSeconds,
        t.trackingStartedAt,
        t.status,
        nowMs
      );

      if (t.status === 'completed' && t.completedAt) {
        const endMs = new Date(t.completedAt).getTime();
        const startMs = t.receivedConfirmedAt
          ? new Date(t.receivedConfirmedAt).getTime()
          : t.createdAt?.toMillis?.() ?? NaN;
        if (!Number.isNaN(endMs) && !Number.isNaN(startMs) && endMs >= startMs) {
          turnarounds.push(Math.floor((endMs - startMs) / 1000));
        }
      }
    }

    const avgTurnaroundSeconds =
      turnarounds.length > 0
        ? Math.round(turnarounds.reduce((acc, v) => acc + v, 0) / turnarounds.length)
        : 0;

    return {
      employee,
      active: notStarted + working,
      notStarted,
      working,
      review,
      completed,
      overdue,
      avgTurnaroundSeconds,
      totalTrackedSeconds,
    };
  });
}

function csvCell(raw: string | number | undefined | null): string {
  const str = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportTicketsToCsv(
  tickets: Ticket[],
  deptMap: Map<string, string>,
  nowMs: number
): void {
  const headers = [
    'Code',
    'Title',
    'Phase',
    'Department',
    'Assignee',
    'Priority',
    'Status',
    'Deadline',
    'Elapsed',
    'Confirmed Started',
    'Submitted for Review',
    'Completed',
    'Proof URL',
    'Completion Note',
    'Review Note',
  ];
  const rows = tickets.map((t) => {
    const elapsed = computeLiveElapsedSeconds(t.elapsedSeconds, t.trackingStartedAt, t.status, nowMs);
    return [
      t.code,
      t.title,
      t.phaseLabel || '',
      deptMap.get(t.departmentId) || 'General',
      t.assigneeName,
      PRIORITY_META[t.priority].label,
      TICKET_STATUS_META[t.status].label,
      t.deadline ? formatShortDate(t.deadline) : '',
      elapsed > 0 ? formatDuration(elapsed) : '00m 00s',
      t.receivedConfirmedAt ? formatDateTime(t.receivedConfirmedAt) : '',
      t.workSubmittedAt ? formatDateTime(t.workSubmittedAt) : '',
      t.completedAt ? formatDateTime(t.completedAt) : '',
      t.proofUrl || '',
      t.completionNote || '',
      t.reviewNote || '',
    ]
      .map(csvCell)
      .join(',');
  });

  const csvContent = [headers.map(csvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `taskflow-tickets-${dateStamp}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const TICKET_STATUS_META: Record<
  TicketStatus,
  { label: string; textClass: string; dotClass: string; bgClass: string; borderClass: string }
> = {
  not_started: {
    label: 'Not Started',
    textClass: 'text-slate-700',
    dotClass: 'bg-slate-400',
    bgClass: 'bg-slate-50',
    borderClass: 'border-slate-200',
  },
  working: {
    label: 'Working',
    textClass: 'text-blue-700',
    dotClass: 'bg-blue-600',
    bgClass: 'bg-blue-50',
    borderClass: 'border-blue-200',
  },
  review: {
    label: 'Open for Review',
    textClass: 'text-amber-700',
    dotClass: 'bg-amber-500',
    bgClass: 'bg-amber-50',
    borderClass: 'border-amber-200',
  },
  completed: {
    label: 'Completed',
    textClass: 'text-emerald-700',
    dotClass: 'bg-emerald-600',
    bgClass: 'bg-emerald-50',
    borderClass: 'border-emerald-200',
  },
  cancelled: {
    label: 'Cancelled',
    textClass: 'text-red-700',
    dotClass: 'bg-red-600',
    bgClass: 'bg-red-50',
    borderClass: 'border-red-200',
  },
};

export const PHASE_STATUS_META: Record<
  PhaseStatus,
  { label: string; textClass: string; bgClass: string; borderClass: string }
> = {
  locked: { label: 'Queued', textClass: 'text-slate-500', bgClass: 'bg-slate-50', borderClass: 'border-slate-200' },
  not_started: { label: 'Assigned', textClass: 'text-slate-700', bgClass: 'bg-white', borderClass: 'border-slate-300' },
  working: { label: 'Working', textClass: 'text-blue-700', bgClass: 'bg-blue-50', borderClass: 'border-blue-200' },
  review: { label: 'Open for Review', textClass: 'text-amber-700', bgClass: 'bg-amber-50', borderClass: 'border-amber-200' },
  completed: { label: 'Completed', textClass: 'text-emerald-700', bgClass: 'bg-emerald-50', borderClass: 'border-emerald-200' },
  cancelled: { label: 'Cancelled', textClass: 'text-red-700', bgClass: 'bg-red-50', borderClass: 'border-red-200' },
};

export const PRIORITY_META: Record<TicketPriority, { label: string; textClass: string }> = {
  low: { label: 'Low', textClass: 'text-slate-500' },
  medium: { label: 'Medium', textClass: 'text-slate-700' },
  high: { label: 'High', textClass: 'text-amber-700' },
  urgent: { label: 'Urgent', textClass: 'text-red-700' },
};

export const REMINDER_STATUS_META: Record<
  ReminderDeliveryStatus,
  { label: string; textClass: string }
> = {
  sent: { label: 'Awaiting Confirmation', textClass: 'text-slate-700' },
  started: { label: 'Confirmed Started', textClass: 'text-blue-700' },
  submitted: { label: 'Submitted for Review', textClass: 'text-amber-700' },
  approved: { label: 'Approved Complete', textClass: 'text-emerald-700' },
  cancelled: { label: 'Cancelled', textClass: 'text-red-700' },
};

export const ACTIVITY_ACTION_LABEL: Record<TicketActivityAction, string> = {
  created: 'Ticket created',
  confirmed_start: 'Confirmed received & started work',
  submitted_review: 'Submitted for review',
  approved: 'Approved completed',
  revised: 'Requested revisions',
  cancelled: 'Cancelled ticket',
  reopened: 'Reopened ticket',
  edited: 'Updated ticket details',
  reminded: 'Resent Email & SMS reminder',
  nudged: 'Sent follow-up nudge',
  phase_advanced: 'Auto-advanced goal phase',
};

export const ANNOUNCEMENT_PRIORITY_META: Record<
  AnnouncementPriority,
  { label: string; textClass: string }
> = {
  normal: { label: 'General', textClass: 'text-slate-500' },
  important: { label: 'Important', textClass: 'text-amber-700' },
  urgent: { label: 'Urgent', textClass: 'text-red-700' },
};

export const RESOURCE_CATEGORY_LABEL: Record<ResourceCategory, string> = {
  guide: 'Guide',
  template: 'Template',
  tool: 'Tool',
  policy: 'Policy',
};

export function resolvePublicAppOrigin(rawOrigin?: string): string {
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_PUBLIC_APP_URL === 'string'
      ? import.meta.env.VITE_PUBLIC_APP_URL.trim()
      : '';
  const candidate = (
    rawOrigin ||
    configured ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  )
    .trim()
    .replace(/\/+$/, '');
  if (!candidate) return '';
  try {
    const u = new URL(candidate);
    if (u.hostname.startsWith('ais-dev-')) {
      u.hostname = 'ais-pre-' + u.hostname.slice('ais-dev-'.length);
    }
    return u.origin;
  } catch {
    return candidate;
  }
}

export function buildConfirmUrl(token: string, action?: 'start' | 'done'): string {
  const origin = resolvePublicAppOrigin();
  const base = `${origin}/?confirm=${encodeURIComponent(token.trim())}`;
  return action ? `${base}&action=${action}` : base;
}
