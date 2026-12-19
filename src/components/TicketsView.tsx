import { useMemo, useState } from 'react';
import { Clock, Download, Plus, Search } from 'lucide-react';
import { Modal } from './Modal';
import { SendEmailModal } from './SendEmailModal';
import { createTicketWithReminders } from '../lib/dataService';
import type { EmailDraftPayload } from '../lib/gmailService';
import {
  addDaysIso,
  computeLiveElapsedSeconds,
  exportTicketsToCsv,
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
  Ticket,
  TicketPriority,
  TicketStatus,
} from '../types';

interface TicketsViewProps {
  tickets: Ticket[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  departments: Department[];
  currentUid: string;
  actorName: string;
  isManager: boolean;
  nowMs: number;
  loading: boolean;
  showNewModal: boolean;
  onSetShowNewModal: (open: boolean) => void;
  onOpenTicket: (ticket: Ticket) => void;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

const STATUS_FILTERS: Array<{ key: 'all' | TicketStatus; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'not_started', label: 'Not Started' },
  { key: 'working', label: 'Working' },
  { key: 'review', label: 'Open for Review' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

export function TicketsView({
  tickets,
  employees,
  employeeContacts,
  departments,
  currentUid,
  actorName,
  isManager,
  nowMs,
  loading,
  showNewModal,
  onSetShowNewModal,
  onOpenTicket,
  onNotify,
}: TicketsViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | TicketStatus>('all');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');

  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [priority, setPriority] = useState<TicketPriority>('medium');
  const [departmentId, setDepartmentId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [deadlineLocal, setDeadlineLocal] = useState(() => toDateTimeLocalValue(addDaysIso(2)));
  const [saving, setSaving] = useState(false);
  const [emailDraft, setEmailDraft] = useState<EmailDraftPayload | null>(null);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (deptFilter !== 'all' && t.departmentId !== deptFilter) return false;
      if (q) {
        const hay = `${t.code} ${t.title} ${t.assigneeName} ${t.phaseLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tickets, statusFilter, deptFilter, searchText]);

  const handleExportCsv = () => {
    if (filtered.length === 0) {
      onNotify('info', 'No tickets match the current view to export.');
      return;
    }
    exportTicketsToCsv(filtered, deptMap, nowMs);
    onNotify('success', `Exported ${filtered.length} ticket${filtered.length === 1 ? '' : 's'} to CSV.`);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      onNotify('error', 'Please enter a ticket title.');
      return;
    }
    setSaving(true);
    try {
      const emp = employees.find((item) => item.id === assigneeId) ?? null;
      const contact = emp ? employeeContacts[emp.id] : undefined;
      const deadlineIso = fromDateTimeLocalValue(deadlineLocal);
      const { ticketId, ticketCode, confirmToken } = await createTicketWithReminders(currentUid, actorName, {
        title,
        instructions,
        priority,
        departmentId: departmentId || emp?.departmentId || '',
        assignee: emp,
        assigneeGmail: contact?.gmail || '',
        assigneeSms: contact?.smsNumber || '',
        deadline: deadlineIso,
      });
      const createdTitle = title;
      const createdInstructions = instructions;
      setTitle('');
      setInstructions('');
      setPriority('medium');
      setDepartmentId('');
      setAssigneeId('');
      setDeadlineLocal(toDateTimeLocalValue(addDaysIso(2)));
      onSetShowNewModal(false);
      if (emp) {
        onNotify('info', `Ticket ${ticketCode} created for ${emp.name}. Confirm below to send via Gmail.`);
        setEmailDraft({
          ticketId,
          ticketCode,
          ticketTitle: createdTitle.trim(),
          instructions: createdInstructions,
          deadline: deadlineIso,
          recipientName: emp.name,
          recipientEmail: contact?.gmail || '',
          confirmToken,
        });
      } else {
        onNotify('success', `Ticket ${ticketCode} created.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create ticket.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
          {STATUS_FILTERS.map((f) => {
            const active = statusFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setStatusFilter(f.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search tickets..."
              className="pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg w-44 sm:w-52 focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>
          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="all">All departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Data table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3 animate-pulse">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-800">No matching tickets</p>
            <p className="text-xs text-slate-500 mt-1">
              {tickets.length === 0
                ? isManager
                  ? 'Create your first ticket to send Email & SMS confirmation reminders.'
                  : 'No tickets have been assigned to you yet.'
                : 'Try adjusting your status, department, or search filter.'}
            </p>
            {isManager && tickets.length === 0 ? (
              <button
                type="button"
                onClick={() => onSetShowNewModal(true)}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
              >
                <Plus className="w-3.5 h-3.5" />
                Create first ticket
              </button>
            ) : null}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6 whitespace-nowrap">Ticket</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Assignee</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Priority</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Deadline</th>
                  <th className="py-2.5 px-6 text-right whitespace-nowrap">Tracked</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((t) => {
                  const statusMeta = TICKET_STATUS_META[t.status];
                  const prioMeta = PRIORITY_META[t.priority];
                  const overdue = isOverdue(t.deadline, t.status);
                  const elapsed = computeLiveElapsedSeconds(
                    t.elapsedSeconds,
                    t.trackingStartedAt,
                    t.status,
                    nowMs
                  );
                  return (
                    <tr
                      key={t.id}
                      onClick={() => onOpenTicket(t)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-6 min-w-[240px]">
                        <div className="font-medium text-slate-900 truncate max-w-sm">{t.title}</div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                          <span className="font-mono tabular-nums">{t.code}</span>
                          {t.phaseLabel ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">Phase {t.phaseLabel}</span>
                            </>
                          ) : null}
                          {deptMap.get(t.departmentId) ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{deptMap.get(t.departmentId)}</span>
                            </>
                          ) : null}
                          {t.proofUrl ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-emerald-700 font-medium">Proof attached</span>
                            </>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{t.assigneeName}</td>
                      <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${prioMeta.textClass}`}>
                        {prioMeta.label}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`text-xs font-medium ${statusMeta.textClass}`}>{statusMeta.label}</span>
                      </td>
                      <td
                        className={`py-3 px-4 font-mono text-xs tabular-nums whitespace-nowrap ${
                          overdue ? 'text-red-700 font-medium' : 'text-slate-600'
                        }`}
                      >
                        {formatShortDate(t.deadline)}
                        {overdue ? ' · Late' : ''}
                      </td>
                      <td className="py-3 px-6 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 justify-end">
                          {t.status === 'working' ? <Clock className="w-3.5 h-3.5 text-blue-600" /> : null}
                          {elapsed > 0 || t.status === 'working' ? formatDuration(elapsed) : '—'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Ticket Modal */}
      {showNewModal ? (
        <Modal
          title="Create Ticket"
          subtitle="Assigning an employee automatically dispatches Gmail and SMS reminders with two confirmation buttons."
          onClose={() => onSetShowNewModal(false)}
        >
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Ticket title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Prepare Q1 onboarding packet"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Instructions for employee
              </label>
              <textarea
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Outline deliverables, links, and acceptance criteria..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Assign employee</label>
                <select
                  value={assigneeId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setAssigneeId(nextId);
                    const emp = employees.find((item) => item.id === nextId);
                    if (emp?.departmentId && !departmentId) setDepartmentId(emp.departmentId);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Unassigned</option>
                  {employees.filter((e) => e.active).map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name}
                    </option>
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
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => onSetShowNewModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {saving ? 'Assigning...' : 'Create & Send Reminders'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {emailDraft ? (
        <SendEmailModal
          draft={emailDraft}
          actorUid={currentUid}
          actorName={actorName}
          onClose={() => setEmailDraft(null)}
          onSent={(toEmail) => {
            setEmailDraft(null);
            onNotify('success', `Email sent via Gmail to ${toEmail}.`);
          }}
        />
      ) : null}
    </div>
  );
}
