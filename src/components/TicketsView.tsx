import { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  CheckSquare,
  Clock,
  Columns3,
  Download,
  LayoutList,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import { Modal } from './Modal';
import { SendEmailModal } from './SendEmailModal';
import { SubmitWorkModal } from './SubmitWorkModal';
import {
  bulkUpdateTickets,
  confirmTicketStarted,
  confirmTicketSubmittedForReview,
  createTicketWithReminders,
  managerReviewTicket,
  resendTicketReminders,
} from '../lib/dataService';
import {
  autoDispatchIfConfigured,
  type ProviderStatus,
} from '../lib/dispatchService';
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
  Reminder,
  Ticket,
  TicketPriority,
  TicketStatus,
} from '../types';

interface TicketsViewProps {
  tickets: Ticket[];
  reminders: Reminder[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  departments: Department[];
  currentUid: string;
  currentEmployeeId: string;
  actorName: string;
  isManager: boolean;
  providerStatus: ProviderStatus;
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

const BOARD_COLUMNS: Array<{ status: TicketStatus; title: string }> = [
  { status: 'not_started', title: 'Not Started' },
  { status: 'working', title: 'Working' },
  { status: 'review', title: 'Open for Review' },
  { status: 'completed', title: 'Completed' },
  { status: 'cancelled', title: 'Cancelled' },
];

export function TicketsView({
  tickets,
  reminders,
  employees,
  employeeContacts,
  departments,
  currentUid,
  currentEmployeeId,
  actorName,
  isManager,
  providerStatus,
  nowMs,
  loading,
  showNewModal,
  onSetShowNewModal,
  onOpenTicket,
  onNotify,
}: TicketsViewProps) {
  const [viewMode, setViewMode] = useState<'table' | 'board'>('table');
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

  // Kanban one-click action state
  const [movingTicketId, setMovingTicketId] = useState<string | null>(null);
  const [submitTarget, setSubmitTarget] = useState<Ticket | null>(null);

  // Manager bulk selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkAssigneeId, setBulkAssigneeId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const remindersByTicket = useMemo(() => {
    const map = new Map<string, Reminder[]>();
    for (const r of reminders) {
      const list = map.get(r.ticketId);
      if (list) list.push(r);
      else map.set(r.ticketId, [r]);
    }
    return map;
  }, [reminders]);

  const boardTickets = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return tickets.filter((t) => {
      if (deptFilter !== 'all' && t.departmentId !== deptFilter) return false;
      if (q) {
        const hay = `${t.code} ${t.title} ${t.assigneeName} ${t.phaseLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tickets, deptFilter, searchText]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return boardTickets;
    return boardTickets.filter((t) => t.status === statusFilter);
  }, [boardTickets, statusFilter]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [statusFilter, deptFilter, searchText]);

  const selectedTickets = useMemo(
    () => filtered.filter((t) => selectedIds.has(t.id)),
    [filtered, selectedIds]
  );
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((t) => selectedIds.has(t.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((t) => t.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkReassign = async () => {
    if (selectedTickets.length === 0) return;
    const emp = employees.find((e) => e.id === bulkAssigneeId) ?? null;
    if (!emp) {
      onNotify('error', 'Select an employee to reassign the selected tickets.');
      return;
    }
    setBulkBusy(true);
    try {
      await bulkUpdateTickets({
        actorUid: currentUid,
        actorName,
        tickets: selectedTickets,
        action: 'reassign',
        assignee: emp,
      });
      const contact = employeeContacts[emp.id];
      let liveCount = 0;
      await Promise.all(
        selectedTickets.map(async (t) => {
          const disp = await autoDispatchIfConfigured({
            status: providerStatus,
            request: {
              ticketId: t.id,
              ticketCode: t.code,
              ticketTitle: t.title,
              phaseLabel: t.phaseLabel,
              instructions: t.instructions,
              deadline: t.deadline,
              confirmToken: t.confirmToken,
              recipientName: emp.name,
              recipientEmail: contact?.gmail || '',
              recipientPhone: contact?.smsNumber || '',
            },
            actorUid: currentUid,
            actorName,
          });
          if (disp?.dispatched) liveCount += 1;
        })
      );
      setSelectedIds(new Set());
      setBulkAssigneeId('');
      onNotify(
        'success',
        liveCount > 0
          ? `Reassigned ${selectedTickets.length} ticket${selectedTickets.length === 1 ? '' : 's'} to ${emp.name} and sent ${liveCount} live reminder${liveCount === 1 ? '' : 's'}.`
          : `Reassigned ${selectedTickets.length} ticket${selectedTickets.length === 1 ? '' : 's'} to ${emp.name}.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Bulk reassignment failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkNudge = async () => {
    const eligible = selectedTickets
      .map((ticket) => ({
        ticket,
        emp: employees.find((e) => e.id === ticket.assigneeId) ?? null,
      }))
      .filter((x): x is { ticket: Ticket; emp: Employee } => Boolean(x.emp));
    if (eligible.length === 0) {
      onNotify('info', 'None of the selected tickets have an assigned employee.');
      return;
    }
    setBulkBusy(true);
    try {
      let liveSent = 0;
      await Promise.all(
        eligible.map(async ({ ticket, emp }) => {
          const contact = employeeContacts[emp.id];
          await resendTicketReminders(
            currentUid,
            actorName,
            ticket,
            emp,
            contact?.gmail || '',
            contact?.smsNumber || '',
            { isNudge: true, nudgeReason: 'Bulk follow-up reminder' }
          );
          const disp = await autoDispatchIfConfigured({
            status: providerStatus,
            request: {
              ticketId: ticket.id,
              ticketCode: ticket.code,
              ticketTitle: ticket.title,
              phaseLabel: ticket.phaseLabel,
              instructions: ticket.instructions,
              deadline: ticket.deadline,
              confirmToken: ticket.confirmToken,
              recipientName: emp.name,
              recipientEmail: contact?.gmail || '',
              recipientPhone: contact?.smsNumber || '',
              isNudge: true,
              nudgeReason: 'Bulk follow-up reminder',
            },
            actorUid: currentUid,
            actorName,
          });
          if (disp?.dispatched) liveSent += 1;
        })
      );
      setSelectedIds(new Set());
      onNotify(
        'success',
        liveSent > 0
          ? `Sent ${liveSent} live follow-up nudge${liveSent === 1 ? '' : 's'} and updated the inbox.`
          : `Queued ${eligible.length} follow-up nudge${eligible.length === 1 ? '' : 's'} in Reminders & Inbox.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Bulk nudge failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkStatus = async (action: 'complete' | 'cancel') => {
    if (selectedTickets.length === 0) return;
    setBulkBusy(true);
    try {
      await bulkUpdateTickets({
        actorUid: currentUid,
        actorName,
        tickets: selectedTickets,
        action,
      });
      const count = selectedTickets.length;
      setSelectedIds(new Set());
      onNotify(
        'success',
        action === 'complete'
          ? `Marked ${count} ticket${count === 1 ? '' : 's'} as Completed.`
          : `Cancelled ${count} ticket${count === 1 ? '' : 's'}.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Bulk update failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (filtered.length === 0) {
      onNotify('info', 'No tickets match the current view to export.');
      return;
    }
    exportTicketsToCsv(filtered, deptMap, nowMs);
    onNotify('success', `Exported ${filtered.length} ticket${filtered.length === 1 ? '' : 's'} to CSV.`);
  };

  const canActOnTicket = (ticket: Ticket) =>
    isManager ||
    (Boolean(ticket.assigneeUid) && ticket.assigneeUid === currentUid) ||
    (Boolean(currentEmployeeId) && ticket.assigneeId === currentEmployeeId);

  const handleStageStart = async (ticket: Ticket) => {
    setMovingTicketId(ticket.id);
    try {
      await confirmTicketStarted(
        ticket,
        remindersByTicket.get(ticket.id) ?? [],
        currentUid,
        actorName
      );
      onNotify('success', `${ticket.code} moved to Working. Live timer started.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to start ticket.');
    } finally {
      setMovingTicketId(null);
    }
  };

  const handleStageSubmit = async (proofUrl: string, completionNote: string) => {
    if (!submitTarget) return;
    const ticket = submitTarget;
    setMovingTicketId(ticket.id);
    try {
      const res = await confirmTicketSubmittedForReview({
        actorUid: currentUid,
        actorName,
        isManager,
        ticket,
        ticketReminders: remindersByTicket.get(ticket.id) ?? [],
        employees,
        employeeContacts,
        proofUrl,
        completionNote,
      });
      setSubmitTarget(null);
      if (res.launchedDispatch) {
        const disp = await autoDispatchIfConfigured({
          status: providerStatus,
          request: {
            ticketId: res.launchedDispatch.ticketId,
            ticketCode: res.launchedDispatch.ticketCode,
            ticketTitle: res.launchedDispatch.ticketTitle,
            phaseLabel: res.launchedDispatch.phaseLabel,
            instructions: res.launchedDispatch.instructions,
            deadline: res.launchedDispatch.deadline,
            confirmToken: res.launchedDispatch.confirmToken,
            recipientName: res.launchedDispatch.recipientName,
            recipientEmail: res.launchedDispatch.recipientEmail,
            recipientPhone: res.launchedDispatch.recipientPhone,
          },
          actorUid: currentUid,
          actorName,
        });
        if (disp) onNotify(disp.tone, disp.text);
      }
      if (res.advancedToLabel) {
        onNotify('success', `${ticket.code} submitted. Auto-advanced to Phase ${res.advancedToLabel}.`);
      } else if (res.goalCompleted) {
        onNotify('success', `${ticket.code} submitted. Goal completed.`);
      } else {
        onNotify('success', `${ticket.code} submitted for review.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit ticket.');
    } finally {
      setMovingTicketId(null);
    }
  };

  const handleStageDecision = async (
    ticket: Ticket,
    decision: 'approve' | 'revise' | 'cancel' | 'reopen'
  ) => {
    setMovingTicketId(ticket.id);
    try {
      const res = await managerReviewTicket({
        actorUid: currentUid,
        actorName,
        ticket,
        ticketReminders: remindersByTicket.get(ticket.id) ?? [],
        decision,
        reviewNote: '',
        employees,
        employeeContacts,
      });
      if (res.launchedDispatch) {
        const disp = await autoDispatchIfConfigured({
          status: providerStatus,
          request: {
            ticketId: res.launchedDispatch.ticketId,
            ticketCode: res.launchedDispatch.ticketCode,
            ticketTitle: res.launchedDispatch.ticketTitle,
            phaseLabel: res.launchedDispatch.phaseLabel,
            instructions: res.launchedDispatch.instructions,
            deadline: res.launchedDispatch.deadline,
            confirmToken: res.launchedDispatch.confirmToken,
            recipientName: res.launchedDispatch.recipientName,
            recipientEmail: res.launchedDispatch.recipientEmail,
            recipientPhone: res.launchedDispatch.recipientPhone,
          },
          actorUid: currentUid,
          actorName,
        });
        if (disp) onNotify(disp.tone, disp.text);
      }
      if (decision === 'approve') {
        onNotify(
          'success',
          res.advancedToLabel
            ? `${ticket.code} approved. Phase ${res.advancedToLabel} auto-assigned.`
            : res.goalCompleted
              ? `${ticket.code} approved. Goal completed.`
              : `${ticket.code} marked Completed.`
        );
      } else if (decision === 'revise') {
        onNotify('info', `${ticket.code} returned to Working for revisions.`);
      } else if (decision === 'cancel') {
        onNotify('info', `${ticket.code} cancelled.`);
      } else {
        onNotify('info', `${ticket.code} reopened to Not Started.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update ticket status.');
    } finally {
      setMovingTicketId(null);
    }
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
        const disp = await autoDispatchIfConfigured({
          status: providerStatus,
          request: {
            ticketId,
            ticketCode,
            ticketTitle: createdTitle.trim(),
            instructions: createdInstructions,
            deadline: deadlineIso,
            confirmToken,
            recipientName: emp.name,
            recipientEmail: contact?.gmail || '',
            recipientPhone: contact?.smsNumber || '',
          },
          actorUid: currentUid,
          actorName,
        });
        if (disp) {
          onNotify(disp.tone, disp.text);
        }

        if (!providerStatus.sendgridConfigured && contact?.gmail) {
          if (!disp) {
            onNotify('info', `Ticket ${ticketCode} created for ${emp.name}. Confirm below to send via Gmail.`);
          }
          setEmailDraft({
            ticketId,
            ticketCode,
            ticketTitle: createdTitle.trim(),
            instructions: createdInstructions,
            deadline: deadlineIso,
            recipientName: emp.name,
            recipientEmail: contact.gmail,
            confirmToken,
          });
        } else if (!disp) {
          onNotify('info', `Ticket ${ticketCode} queued in Reminders & Inbox for ${emp.name}.`);
        }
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
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'table'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              Table
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('board');
                setStatusFilter('all');
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'board'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Columns3 className="w-3.5 h-3.5" />
              Board
            </button>
          </div>

          {viewMode === 'table' ? (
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
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 sm:flex-none min-w-[140px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search tickets..."
              className="pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg w-full sm:w-52 focus:border-[#1D4ED8] focus:outline-none"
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

      {/* Contextual bulk action bar (managers only, table view) */}
      {viewMode === 'table' && isManager && selectedTickets.length > 0 ? (
        <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-[#1D4ED8] font-mono tabular-nums">
              {selectedTickets.length} selected
            </span>
            <div className="flex items-center gap-2">
              <select
                value={bulkAssigneeId}
                onChange={(e) => setBulkAssigneeId(e.target.value)}
                disabled={bulkBusy}
                className="px-2.5 py-1.5 text-xs bg-white border border-blue-200 rounded-lg text-slate-800"
              >
                <option value="">Reassign to...</option>
                {employees.filter((e) => e.active).map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={bulkBusy || !bulkAssigneeId}
                onClick={() => void handleBulkReassign()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap"
              >
                Assign
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkNudge()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-white border border-blue-200 rounded-lg hover:bg-blue-100/60 disabled:opacity-50 whitespace-nowrap"
            >
              <BellRing className="w-3.5 h-3.5" />
              Nudge
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkStatus('complete')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-white border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:opacity-50 whitespace-nowrap"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Complete
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkStatus('cancel')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
            >
              <XCircle className="w-3.5 h-3.5" />
              Cancel
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setSelectedIds(new Set())}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {/* Data table or Kanban board */}
      {viewMode === 'board' ? (
        loading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4 animate-pulse">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-64 bg-white border border-slate-200 rounded-xl" />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto pb-2 snap-x snap-mandatory -mx-4 px-4 sm:mx-0 sm:px-0">
            <div className="grid grid-flow-col auto-cols-[84vw] sm:auto-cols-[272px] xl:auto-cols-[minmax(256px,1fr)] gap-3 sm:gap-4 items-start">
              {BOARD_COLUMNS.map((col) => {
                const colMeta = TICKET_STATUS_META[col.status];
                const colTickets = boardTickets.filter((t) => t.status === col.status);
                return (
                  <section
                    key={col.status}
                    className="snap-start bg-slate-100/80 border border-slate-200 rounded-xl flex flex-col max-h-[calc(100dvh-230px)]"
                  >
                    <header className="px-3.5 py-2.5 border-b border-slate-200/80 flex items-center justify-between gap-2 shrink-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${colMeta.dotClass}`} />
                        <h3 className="text-xs font-semibold text-slate-800 truncate">{col.title}</h3>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-slate-500 shrink-0">
                        {colTickets.length}
                      </span>
                    </header>

                    <div className="p-2.5 space-y-2.5 overflow-y-auto flex-1">
                      {colTickets.length === 0 ? (
                        <div className="py-8 px-3 text-center text-xs text-slate-400">
                          No tickets
                        </div>
                      ) : (
                        colTickets.map((t) => {
                          const prioMeta = PRIORITY_META[t.priority];
                          const overdue = isOverdue(t.deadline, t.status);
                          const elapsed = computeLiveElapsedSeconds(
                            t.elapsedSeconds,
                            t.trackingStartedAt,
                            t.status,
                            nowMs
                          );
                          const subTotal = t.subtaskTotal ?? 0;
                          const subDone = t.subtaskDone ?? 0;
                          const canAct = canActOnTicket(t);
                          const isBusy = movingTicketId === t.id;

                          return (
                            <article
                              key={t.id}
                              onClick={() => onOpenTicket(t)}
                              className="bg-white border border-slate-200 rounded-lg p-3 hover:border-slate-300 transition-colors cursor-pointer space-y-2.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono tabular-nums text-slate-500">
                                    {t.code}
                                  </span>
                                  {t.phaseLabel ? (
                                    <span className="font-mono text-slate-400 truncate">
                                      P{t.phaseLabel}
                                    </span>
                                  ) : null}
                                </div>
                                <span className={`font-medium shrink-0 ${prioMeta.textClass}`}>
                                  {prioMeta.label}
                                </span>
                              </div>

                              <div className="text-sm font-medium text-slate-900 leading-snug line-clamp-2">
                                {t.title}
                              </div>

                              <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                                <span className="truncate">{t.assigneeName}</span>
                                <span
                                  className={`font-mono text-[11px] tabular-nums shrink-0 ${
                                    overdue ? 'text-red-700 font-medium' : ''
                                  }`}
                                >
                                  {formatShortDate(t.deadline)}
                                  {overdue ? ' · Late' : ''}
                                </span>
                              </div>

                              {subTotal > 0 || elapsed > 0 || t.status === 'working' ? (
                                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
                                  {subTotal > 0 ? (
                                    <span className="inline-flex items-center gap-1">
                                      <CheckSquare className="w-3 h-3 text-slate-400" />
                                      {subDone}/{subTotal}
                                    </span>
                                  ) : (
                                    <span />
                                  )}
                                  {elapsed > 0 || t.status === 'working' ? (
                                    <span className="inline-flex items-center gap-1">
                                      {t.status === 'working' ? (
                                        <Clock className="w-3 h-3 text-blue-600" />
                                      ) : null}
                                      {formatDuration(elapsed)}
                                    </span>
                                  ) : null}
                                </div>
                              ) : null}

                              {/* One-click stage moves */}
                              {(t.status === 'not_started' && (canAct || isManager)) ||
                              (t.status === 'working' && canAct) ||
                              (t.status === 'review' && isManager) ||
                              ((t.status === 'completed' || t.status === 'cancelled') && isManager) ? (
                                <div
                                  className="pt-2 border-t border-slate-100 flex items-center gap-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {t.status === 'not_started' ? (
                                    <>
                                      {canAct ? (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleStageStart(t)}
                                          className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
                                        >
                                          <Play className="w-3 h-3" />
                                          {isBusy ? '...' : 'Start'}
                                        </button>
                                      ) : null}
                                      {isManager ? (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleStageDecision(t, 'cancel')}
                                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-md hover:text-red-700 hover:border-red-200 hover:bg-red-50 disabled:opacity-50"
                                        >
                                          Cancel
                                        </button>
                                      ) : null}
                                    </>
                                  ) : null}

                                  {t.status === 'working' && canAct ? (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setSubmitTarget(t)}
                                      className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      <Send className="w-3 h-3" />
                                      Submit
                                    </button>
                                  ) : null}

                                  {t.status === 'review' && isManager ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleStageDecision(t, 'approve')}
                                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
                                      >
                                        <CheckCircle2 className="w-3 h-3" />
                                        Approve
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleStageDecision(t, 'revise')}
                                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 disabled:opacity-50"
                                      >
                                        Revise
                                      </button>
                                    </>
                                  ) : null}

                                  {(t.status === 'completed' || t.status === 'cancelled') && isManager ? (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleStageDecision(t, 'reopen')}
                                      className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-50"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      Reopen
                                    </button>
                                  ) : null}
                                </div>
                              ) : null}
                            </article>
                          );
                        })
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        )
      ) : (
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
            <>
              {/* Mobile card list */}
              <div className="md:hidden divide-y divide-slate-100">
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
                  const subTotal = t.subtaskTotal ?? 0;
                  const subDone = t.subtaskDone ?? 0;
                  return (
                    <div
                      key={t.id}
                      onClick={() => onOpenTicket(t)}
                      className={`p-4 space-y-2 active:bg-slate-50 cursor-pointer ${
                        selectedIds.has(t.id) ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 text-[11px] text-slate-500">
                          {isManager ? (
                            <input
                              type="checkbox"
                              checked={selectedIds.has(t.id)}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleSelectOne(t.id)}
                              aria-label={`Select ticket ${t.code}`}
                              className="rounded border-slate-300 shrink-0"
                            />
                          ) : null}
                          <span className="font-mono tabular-nums text-slate-600">{t.code}</span>
                          {t.phaseLabel ? (
                            <span className="font-mono text-slate-400">P{t.phaseLabel}</span>
                          ) : null}
                          <span className={`font-medium ${prioMeta.textClass}`}>{prioMeta.label}</span>
                        </div>
                        <span className={`text-[11px] font-medium shrink-0 ${statusMeta.textClass}`}>
                          {statusMeta.label}
                        </span>
                      </div>

                      <div className="text-sm font-medium text-slate-900 leading-snug">{t.title}</div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span className="truncate">{t.assigneeName}</span>
                        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                          {subTotal > 0 ? (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              <CheckSquare className="w-3 h-3 text-slate-400" />
                              {subDone}/{subTotal}
                            </span>
                          ) : null}
                          <span className={overdue ? 'text-red-700 font-medium' : ''}>
                            {formatShortDate(t.deadline)}
                            {overdue ? ' · Late' : ''}
                          </span>
                          {elapsed > 0 || t.status === 'working' ? (
                            <span className="inline-flex items-center gap-1 text-slate-700">
                              {t.status === 'working' ? <Clock className="w-3 h-3 text-blue-600" /> : null}
                              {formatDuration(elapsed)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                    {isManager ? (
                      <th className="py-2.5 pl-5 pr-1 w-10">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          onChange={toggleSelectAll}
                          aria-label="Select all visible tickets"
                          className="rounded border-slate-300"
                        />
                      </th>
                    ) : null}
                    <th className={`py-2.5 ${isManager ? 'px-3' : 'px-6'} whitespace-nowrap`}>Ticket</th>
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
                    const subTotal = t.subtaskTotal ?? 0;
                    const subDone = t.subtaskDone ?? 0;
                    return (
                      <tr
                        key={t.id}
                        onClick={() => onOpenTicket(t)}
                        className={`hover:bg-slate-50 transition-colors cursor-pointer ${
                          selectedIds.has(t.id) ? 'bg-blue-50/40' : ''
                        }`}
                      >
                        {isManager ? (
                          <td
                            className="py-3 pl-5 pr-1 w-10"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={selectedIds.has(t.id)}
                              onChange={() => toggleSelectOne(t.id)}
                              aria-label={`Select ticket ${t.code}`}
                              className="rounded border-slate-300"
                            />
                          </td>
                        ) : null}
                        <td className={`py-3 ${isManager ? 'px-3' : 'px-6'} min-w-[240px]`}>
                          <div className="font-medium text-slate-900 truncate max-w-sm">{t.title}</div>
                          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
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
                            {subTotal > 0 ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-slate-600">
                                  {subDone}/{subTotal} subtasks
                                </span>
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
            </>
          )}
        </div>
      )}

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

      {submitTarget ? (
        <SubmitWorkModal
          ticketCode={submitTarget.code}
          ticketTitle={submitTarget.title}
          initialProofUrl={submitTarget.proofUrl}
          initialCompletionNote={submitTarget.completionNote}
          busy={movingTicketId === submitTarget.id}
          onCancel={() => setSubmitTarget(null)}
          onSubmit={handleStageSubmit}
        />
      ) : null}
    </div>
  );
}
