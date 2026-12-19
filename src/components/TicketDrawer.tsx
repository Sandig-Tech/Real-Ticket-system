import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  History,
  Mail,
  Play,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { SubmitWorkModal } from './SubmitWorkModal';
import { SendEmailModal } from './SendEmailModal';
import type { EmailDraftPayload } from '../lib/gmailService';
import {
  confirmTicketStarted,
  confirmTicketSubmittedForReview,
  deleteTicket,
  fetchTicketActivity,
  managerReviewTicket,
  resendTicketReminders,
  updateTicketDetails,
} from '../lib/dataService';
import {
  ACTIVITY_ACTION_LABEL,
  buildConfirmUrl,
  computeLiveElapsedSeconds,
  formatDateTime,
  formatDuration,
  formatShortDate,
  fromDateTimeLocalValue,
  isOverdue,
  PRIORITY_META,
  TICKET_STATUS_META,
  toDateTimeLocalValue,
} from '../lib/format';
import type {
  Department,
  Employee,
  PrivateContact,
  Reminder,
  Ticket,
  TicketActivity,
  TicketPriority,
} from '../types';

interface TicketDrawerProps {
  ticket: Ticket;
  reminders: Reminder[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  departments: Department[];
  currentUid: string;
  actorName: string;
  currentEmployeeId: string;
  isManager: boolean;
  nowMs: number;
  onClose: () => void;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function TicketDrawer({
  ticket,
  reminders,
  employees,
  employeeContacts,
  departments,
  currentUid,
  actorName,
  currentEmployeeId,
  isManager,
  nowMs,
  onClose,
  onNotify,
}: TicketDrawerProps) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [emailDraft, setEmailDraft] = useState<EmailDraftPayload | null>(null);
  const [reviewNote, setReviewNote] = useState(ticket.reviewNote || '');

  const [activity, setActivity] = useState<TicketActivity[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(true);

  const [title, setTitle] = useState(ticket.title);
  const [instructions, setInstructions] = useState(ticket.instructions);
  const [priority, setPriority] = useState<TicketPriority>(ticket.priority);
  const [deadlineLocal, setDeadlineLocal] = useState(toDateTimeLocalValue(ticket.deadline));
  const [departmentId, setDepartmentId] = useState(ticket.departmentId);
  const [assigneeId, setAssigneeId] = useState(ticket.assigneeId);

  const loadActivity = async () => {
    setLoadingActivity(true);
    try {
      const items = await fetchTicketActivity(ticket.id);
      setActivity(items);
    } catch {
      setActivity([]);
    } finally {
      setLoadingActivity(false);
    }
  };

  useEffect(() => {
    setReviewNote(ticket.reviewNote || '');
    void loadActivity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket.id, ticket.status, ticket.updatedAt?.toMillis?.()]);

  const ticketReminders = reminders.filter((r) => r.ticketId === ticket.id);
  const statusMeta = TICKET_STATUS_META[ticket.status];
  const prioMeta = PRIORITY_META[ticket.priority];
  const overdue = isOverdue(ticket.deadline, ticket.status);
  const elapsed = computeLiveElapsedSeconds(
    ticket.elapsedSeconds,
    ticket.trackingStartedAt,
    ticket.status,
    nowMs
  );
  const confirmUrl = buildConfirmUrl(ticket.confirmToken);
  const canConfirm =
    isManager ||
    ticket.assigneeUid === currentUid ||
    (Boolean(currentEmployeeId) && ticket.assigneeId === currentEmployeeId);
  const assigneeObj = employees.find((e) => e.id === ticket.assigneeId);
  const deptName = departments.find((d) => d.id === ticket.departmentId)?.name || 'Unassigned';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(confirmUrl);
      onNotify('info', 'Confirmation link copied to clipboard.');
    } catch {
      onNotify('info', `Link: ${confirmUrl}`);
    }
  };

  const handleConfirmStart = async () => {
    setBusy(true);
    try {
      await confirmTicketStarted(ticket, ticketReminders, currentUid, actorName);
      onNotify('success', 'Confirmed receipt — live work tracking started.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to confirm start.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDone = async (proofUrl: string, completionNote: string) => {
    setBusy(true);
    try {
      const res = await confirmTicketSubmittedForReview({
        actorUid: currentUid,
        actorName,
        isManager,
        ticket,
        ticketReminders,
        employees,
        employeeContacts,
        proofUrl,
        completionNote,
      });
      setShowSubmitModal(false);
      if (res.advancedToLabel) {
        onNotify('success', `Submitted for review. Phase ${res.advancedToLabel} auto-assigned.`);
      } else if (res.goalCompleted) {
        onNotify('success', 'Submitted for review. All goal phases completed.');
      } else {
        onNotify('success', 'Work confirmed done and opened for review.');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit for review.');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewDecision = async (decision: 'approve' | 'revise' | 'cancel' | 'reopen') => {
    setBusy(true);
    try {
      const res = await managerReviewTicket({
        actorUid: currentUid,
        actorName,
        ticket,
        ticketReminders,
        decision,
        reviewNote,
        employees,
        employeeContacts,
      });
      if (decision === 'approve') {
        onNotify(
          'success',
          res.advancedToLabel
            ? `Ticket approved & Phase ${res.advancedToLabel} unlocked.`
            : 'Ticket approved and marked Completed.'
        );
      } else if (decision === 'revise') {
        onNotify('info', 'Returned to Working for revisions.');
      } else if (decision === 'cancel') {
        onNotify('info', 'Ticket marked Cancelled.');
      } else {
        onNotify('info', 'Ticket reopened to Not Started.');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update review status.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!title.trim()) {
      onNotify('error', 'Ticket title cannot be empty.');
      return;
    }
    setBusy(true);
    try {
      const nextEmp = employees.find((e) => e.id === assigneeId);
      await updateTicketDetails(currentUid, actorName, ticket.id, {
        title,
        instructions,
        priority,
        deadline: fromDateTimeLocalValue(deadlineLocal),
        departmentId,
        assigneeId: nextEmp?.id ?? '',
        assigneeName: nextEmp?.name ?? 'Unassigned',
        assigneeUid: nextEmp?.linkedUid ?? '',
        confirmToken: ticket.confirmToken,
      });
      setEditing(false);
      onNotify('success', 'Ticket updated.');
      await loadActivity();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save ticket.');
    } finally {
      setBusy(false);
    }
  };

  const handleResendReminders = async () => {
    if (!assigneeObj) {
      onNotify('error', 'Assign an employee before sending Email/SMS reminders.');
      return;
    }
    setBusy(true);
    try {
      const contact = employeeContacts[assigneeObj.id];
      await resendTicketReminders(
        currentUid,
        actorName,
        ticket,
        assigneeObj,
        contact?.gmail || '',
        contact?.smsNumber || ''
      );
      onNotify('success', `Email and SMS reminders resent to ${assigneeObj.name}.`);
      await loadActivity();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to resend reminders.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await deleteTicket(ticket);
      onNotify('info', 'Ticket deleted.');
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to delete ticket.');
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="animate-drawer-in w-full max-w-xl bg-white border-l border-slate-200 h-full flex flex-col shadow-xl">
        {/* Drawer header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-medium text-slate-700 tabular-nums">{ticket.code}</span>
              {ticket.phaseLabel ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">Phase {ticket.phaseLabel}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${statusMeta.textClass}`}>{statusMeta.label}</span>
              <span aria-hidden="true">·</span>
              <span className={prioMeta.textClass}>{prioMeta.label} priority</span>
            </div>
            <h2 className="mt-1 text-lg font-semibold text-slate-900 leading-snug">{ticket.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket drawer"
            className="p-1.5 -mr-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Drawer body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Quick stats row */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pb-5 border-b border-slate-200 text-xs">
            <div>
              <div className="text-slate-500">Assignee</div>
              <div className="mt-1 font-medium text-slate-900">{ticket.assigneeName}</div>
              <div className="text-slate-500 mt-0.5">{deptName}</div>
            </div>
            <div>
              <div className="text-slate-500">Deadline</div>
              <div className={`mt-1 font-mono font-medium tabular-nums ${overdue ? 'text-red-700' : 'text-slate-900'}`}>
                {formatShortDate(ticket.deadline)}
              </div>
              {overdue ? <div className="text-red-600 mt-0.5">Overdue</div> : null}
            </div>
            <div>
              <div className="text-slate-500">Elapsed Tracker</div>
              <div className="mt-1 font-mono font-medium text-slate-900 tabular-nums inline-flex items-center gap-1.5">
                <Clock className={`w-3.5 h-3.5 ${ticket.status === 'working' ? 'text-blue-600' : 'text-slate-400'}`} />
                {formatDuration(elapsed)}
              </div>
              <div className="text-slate-500 mt-0.5">
                {ticket.status === 'working' ? 'Tracking live' : 'Paused'}
              </div>
            </div>
          </div>

          {/* Two-button confirmation panel */}
          {canConfirm && (ticket.status === 'not_started' || ticket.status === 'working') ? (
            <section className="space-y-2.5">
              <div className="text-xs font-medium text-slate-700">Employee Confirmation Actions</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={busy || ticket.status !== 'not_started'}
                  onClick={() => void handleConfirmStart()}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-lg border transition-colors bg-[#1D4ED8] text-white border-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed"
                >
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  Confirm Received &amp; Start
                </button>
                <button
                  type="button"
                  disabled={busy || (ticket.status !== 'working' && !isManager)}
                  onClick={() => setShowSubmitModal(true)}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-lg border transition-colors bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed"
                >
                  <Send className="w-3.5 h-3.5 shrink-0" />
                  Confirm Done &amp; Review
                </button>
              </div>
            </section>
          ) : null}

          {/* Submitted Proof-of-Work section */}
          {(ticket.proofUrl || ticket.completionNote) ? (
            <section className="p-4 bg-emerald-50/50 border border-emerald-200 rounded-lg space-y-2 text-xs">
              <div className="font-semibold text-emerald-800">Submitted Proof of Work</div>
              {ticket.proofUrl ? (
                <a
                  href={ticket.proofUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8] hover:underline break-all"
                >
                  <span>{ticket.proofUrl}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
              ) : null}
              {ticket.completionNote ? (
                <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">{ticket.completionNote}</p>
              ) : null}
            </section>
          ) : null}

          {/* Shareable confirmation link */}
          <section className="space-y-2">
            <div className="text-xs font-medium text-slate-500">Confirmation Link (sent via Email &amp; SMS)</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={confirmUrl}
                className="flex-1 min-w-0 font-mono text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-600"
              />
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                title="Copy link"
                className="p-2 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 hover:text-slate-900 shrink-0"
              >
                <Copy className="w-4 h-4" />
              </button>
              <a
                href={confirmUrl}
                className="p-2 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 hover:text-slate-900 shrink-0"
                title="Open confirmation screen"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          </section>

          {/* Details / Edit Form */}
          {editing ? (
            <section className="space-y-3 pt-4 border-t border-slate-200">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Instructions for employee</label>
                <textarea
                  rows={4}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assignee</label>
                  <select
                    value={assigneeId}
                    onChange={(e) => setAssigneeId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>{emp.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Department</label>
                  <select
                    value={departmentId}
                    onChange={(e) => setDepartmentId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">General</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TicketPriority)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Deadline</label>
                  <input
                    type="datetime-local"
                    value={deadlineLocal}
                    onChange={(e) => setDeadlineLocal(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveEdit()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save changes
                </button>
              </div>
            </section>
          ) : (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-slate-500">Instructions</div>
                {isManager ? (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF]"
                  >
                    Edit details
                  </button>
                ) : null}
              </div>
              <p className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-4">
                {ticket.instructions || 'No instructions added yet.'}
              </p>
            </section>
          )}

          {/* Manager Review & Status Controls */}
          {isManager ? (
            <section className="pt-5 border-t border-slate-200 space-y-3">
              <div className="text-xs font-medium text-slate-700">Manager Review &amp; Lifecycle Control</div>
              <textarea
                rows={2}
                placeholder="Optional review feedback or cancellation reason..."
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <div className="flex flex-wrap gap-2">
                {ticket.status === 'review' ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReviewDecision('approve')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Approve &amp; Complete
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReviewDecision('revise')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-60"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Request Revisions
                    </button>
                  </>
                ) : null}
                {(ticket.status === 'completed' || ticket.status === 'cancelled') ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReviewDecision('reopen')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reopen Ticket
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReviewDecision('cancel')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-60"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Cancel Ticket
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !assigneeObj}
                  onClick={() => {
                    if (!assigneeObj) return;
                    const contact = employeeContacts[assigneeObj.id];
                    setEmailDraft({
                      ticketId: ticket.id,
                      ticketCode: ticket.code,
                      ticketTitle: ticket.title,
                      phaseLabel: ticket.phaseLabel,
                      instructions: ticket.instructions,
                      deadline: ticket.deadline,
                      recipientName: assigneeObj.name,
                      recipientEmail: contact?.gmail || '',
                      confirmToken: ticket.confirmToken,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-50"
                >
                  <Mail className="w-3.5 h-3.5" />
                  Send via Gmail
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResendReminders()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  Queue in Inbox
                </button>
              </div>
            </section>
          ) : null}

          {/* Append-only Activity Log */}
          <section className="pt-5 border-t border-slate-200">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-700 mb-3">
              <History className="w-3.5 h-3.5 text-slate-400" />
              <span>Activity Log</span>
            </div>
            {loadingActivity ? (
              <div className="text-xs text-slate-400">Loading activity...</div>
            ) : activity.length === 0 ? (
              <div className="space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between gap-4">
                  <span>Received &amp; started</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {formatDateTime(ticket.receivedConfirmedAt)}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span>Submitted for review</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {formatDateTime(ticket.workSubmittedAt)}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span>Manager approved</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {formatDateTime(ticket.completedAt)}
                  </span>
                </div>
              </div>
            ) : (
              <ol className="space-y-3 border-l border-slate-200 ml-1.5 pl-4">
                {activity.map((ev) => (
                  <li key={ev.id} className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">
                        {ACTIVITY_ACTION_LABEL[ev.action] || ev.action}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums shrink-0">
                        {ev.createdAt?.toDate
                          ? formatDateTime(ev.createdAt.toDate().toISOString())
                          : 'Just now'}
                      </span>
                    </div>
                    <div className="text-slate-600 mt-0.5">
                      {ev.actorName}
                      {ev.detail ? ` — ${ev.detail}` : ''}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        {/* Drawer footer */}
        {isManager ? (
          <div className="px-6 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete ticket
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        ) : null}
      </aside>

      {showSubmitModal ? (
        <SubmitWorkModal
          ticketCode={ticket.code}
          ticketTitle={ticket.title}
          initialProofUrl={ticket.proofUrl}
          initialCompletionNote={ticket.completionNote}
          busy={busy}
          onCancel={() => setShowSubmitModal(false)}
          onSubmit={handleConfirmDone}
        />
      ) : null}

      {emailDraft ? (
        <SendEmailModal
          draft={emailDraft}
          actorUid={currentUid}
          actorName={actorName}
          onClose={() => setEmailDraft(null)}
          onSent={(toEmail) => {
            setEmailDraft(null);
            onNotify('success', `Real email sent via Gmail to ${toEmail}.`);
            void loadActivity();
          }}
        />
      ) : null}
    </div>
  );
}
