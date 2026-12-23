import { ArrowRight, Clock, Database, Mail, Plus, Target, Users } from 'lucide-react';
import {
  computeEmployeeMetrics,
  computeLiveElapsedSeconds,
  formatDuration,
  formatShortDate,
  formatShortDuration,
  isOverdue,
  TICKET_STATUS_META,
} from '../lib/format';
import type {
  Announcement,
  AppTab,
  Department,
  Employee,
  Goal,
  Reminder,
  Ticket,
} from '../types';

interface DashboardViewProps {
  tickets: Ticket[];
  reminders: Reminder[];
  goals: Goal[];
  departments: Department[];
  employees: Employee[];
  announcements: Announcement[];
  nowMs: number;
  nudgeCount?: number;
  isManager: boolean;
  loading: boolean;
  alreadySeeded: boolean;
  seeding: boolean;
  onLoadSample: () => void;
  onOpenTicket: (ticket: Ticket) => void;
  onOpenNewTicket: () => void;
  onNavigate: (tab: AppTab) => void;
}

export function DashboardView({
  tickets,
  reminders,
  goals,
  departments,
  employees,
  announcements,
  nowMs,
  nudgeCount = 0,
  isManager,
  loading,
  alreadySeeded,
  seeding,
  onLoadSample,
  onOpenTicket,
  onOpenNewTicket,
  onNavigate,
}: DashboardViewProps) {
  const counts = {
    not_started: tickets.filter((t) => t.status === 'not_started').length,
    working: tickets.filter((t) => t.status === 'working').length,
    review: tickets.filter((t) => t.status === 'review').length,
    completed: tickets.filter((t) => t.status === 'completed').length,
    cancelled: tickets.filter((t) => t.status === 'cancelled').length,
  };

  const pendingReminders = reminders.filter((r) => r.deliveryStatus === 'sent').length;
  const reviewQueue = tickets.filter((t) => t.status === 'review');
  const activeTickets = tickets.filter((t) => t.status === 'working' || t.status === 'not_started');
  const activeGoals = goals.filter((g) => g.status === 'active');
  const pinnedAnnouncements = announcements.filter((a) => a.pinned).slice(0, 2);

  const deptMap = new Map(departments.map((d) => [d.id, d.name]));
  const teamMetrics = isManager
    ? computeEmployeeMetrics(employees, tickets, nowMs).sort(
        (a, b) => b.overdue - a.overdue || b.active - a.active || b.completed - a.completed
      )
    : [];

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Optional one-click sample loader (never runs automatically) */}
      {isManager && !alreadySeeded && tickets.length === 0 && departments.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Your workspace is ready</h2>
            <p className="text-sm text-slate-600 mt-1 max-w-xl">
              Start by adding departments and tickets, or load a small sample dataset (3 teams, 3 employees, a 5-phase goal, and live Email/SMS reminders) to test the full workflow immediately.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={seeding}
              onClick={onLoadSample}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <Database className="w-4 h-4" />
              {seeding ? 'Loading sample...' : 'Load sample data'}
            </button>
            <button
              type="button"
              onClick={onOpenNewTicket}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#1D4ED8] text-white rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New ticket
            </button>
          </div>
        </div>
      ) : null}

      {/* Lifecycle summary strip — crisp single-level stat row */}
      <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200">
        {[
          { key: 'not_started', label: 'Assigned / Not Started', value: counts.not_started, note: 'Awaiting receipt' },
          { key: 'working', label: 'Working', value: counts.working, note: 'Live tracking active' },
          { key: 'review', label: 'Open for Review', value: counts.review, note: 'Manager decision' },
          { key: 'completed', label: 'Completed', value: counts.completed, note: 'Approved finished' },
          { key: 'cancelled', label: 'Cancelled', value: counts.cancelled, note: 'Closed out' },
        ].map((stat) => (
          <button
            key={stat.key}
            type="button"
            onClick={() => onNavigate('tickets')}
            className="p-5 text-left hover:bg-slate-50/70 transition-colors first:rounded-tl-xl lg:first:rounded-l-xl last:rounded-br-xl lg:last:rounded-r-xl"
          >
            <div className="text-xs font-medium text-slate-500">{stat.label}</div>
            <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {stat.value}
            </div>
            <div className="mt-1 text-xs text-slate-500">{stat.note}</div>
          </button>
        ))}
      </div>

      {/* Main 12-col split: Active Task Tracker + Right Action Column */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Live active tickets table */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Real-Time Active Tasks</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Assign · Confirm · Track · Confirm · Review
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tickets')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0"
            >
              View all tickets
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {activeTickets.length === 0 && reviewQueue.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-800">No active tickets yet</p>
              <p className="text-xs text-slate-500 mt-1">
                {isManager
                  ? 'Create a ticket or launch a phased goal to start live tracking.'
                  : 'Assigned tickets will appear here in real time.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-6 whitespace-nowrap">Ticket</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Assignee</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Deadline</th>
                    <th className="py-2.5 px-6 text-right whitespace-nowrap">Elapsed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {[...reviewQueue, ...activeTickets].slice(0, 8).map((t) => {
                    const meta = TICKET_STATUS_META[t.status];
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
                        <td className="py-3 px-6 min-w-[220px]">
                          <div className="font-medium text-slate-900 truncate max-w-xs">{t.title}</div>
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
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{t.assigneeName}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className={`text-xs font-medium ${meta.textClass}`}>{meta.label}</span>
                        </td>
                        <td className={`py-3 px-4 font-mono text-xs tabular-nums whitespace-nowrap ${overdue ? 'text-red-700 font-medium' : 'text-slate-600'}`}>
                          {formatShortDate(t.deadline)}
                          {overdue ? ' · Overdue' : ''}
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
        </section>

        {/* Right secondary column */}
        <div className="lg:col-span-4 space-y-6">
          {/* Reminders & Inbox summary */}
          <section className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Mail className="w-4 h-4 text-slate-500" />
                <span>Employee Reminders</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('reminders')}
                className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
              >
                Open inbox
              </button>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-3 pt-4 border-t border-slate-100">
              <div>
                <div className="text-xs text-slate-500">Awaiting</div>
                <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                  {pendingReminders}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Flagged</div>
                <div
                  className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                    nudgeCount > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {nudgeCount}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Total sent</div>
                <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                  {reminders.length}
                </div>
              </div>
            </div>
            <p className="mt-3 text-xs text-slate-500 leading-relaxed">
              Use the Email &amp; SMS Inbox to test both confirmation buttons directly or copy shareable tracking links.
            </p>
          </section>

          {/* Active phased goals */}
          <section className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Target className="w-4 h-4 text-slate-500" />
                <span>Phased Goals</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('goals')}
                className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
              >
                Manage
              </button>
            </div>
            {activeGoals.length === 0 ? (
              <p className="mt-4 pt-4 border-t border-slate-100 text-xs text-slate-500">
                No active goals yet. Create a goal with phases 1.1–1.5 for automatic handoffs.
              </p>
            ) : (
              <div className="mt-4 pt-4 border-t border-slate-100 space-y-4">
                {activeGoals.slice(0, 3).map((g) => {
                  const pct = g.totalPhases > 0 ? Math.round((g.completedPhases / g.totalPhases) * 100) : 0;
                  return (
                    <div key={g.id}>
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="font-medium text-slate-900 truncate">{g.title}</span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                          {g.completedPhases}/{g.totalPhases}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#1D4ED8] rounded-full transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        Active: Phase {g.currentPhaseLabel} ·{' '}
                        {g.autoAssignMode === 'handoff' ? 'Auto handoff' : 'Same member'}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Pinned announcement */}
          {pinnedAnnouncements.length > 0 ? (
            <section className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between gap-3 mb-3">
                <h3 className="text-sm font-semibold text-slate-900">Pinned Notice</h3>
                <button
                  type="button"
                  onClick={() => onNavigate('announcements')}
                  className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                >
                  All notices
                </button>
              </div>
              {pinnedAnnouncements.map((a) => (
                <div key={a.id} className="pt-3 border-t border-slate-100 first:pt-0 first:border-t-0">
                  <div className="text-sm font-medium text-slate-900">{a.title}</div>
                  <p className="mt-1 text-xs text-slate-600 line-clamp-3 leading-relaxed">{a.body}</p>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      </div>

      {/* Team Workload & Performance (managers) */}
      {isManager && teamMetrics.length > 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-500" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Team Workload &amp; Performance</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Per-member active load, overdue count, and average turnaround time
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('team')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0"
            >
              Manage team
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6 whitespace-nowrap">Member</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Active</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Review</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Completed</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Overdue</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Avg Turnaround</th>
                  <th className="py-2.5 px-6 text-right whitespace-nowrap">Tracked Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {teamMetrics.map((m) => (
                  <tr key={m.employee.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{m.employee.name}</div>
                      <div className="text-xs text-slate-500">
                        {deptMap.get(m.employee.departmentId) || m.employee.jobTitle || 'Team Member'}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-800">
                      {m.active}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-amber-700">
                      {m.review}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-emerald-700">
                      {m.completed}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono text-xs tabular-nums ${
                        m.overdue > 0 ? 'text-red-700 font-semibold' : 'text-slate-400'
                      }`}
                    >
                      {m.overdue}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {formatShortDuration(m.avgTurnaroundSeconds)}
                    </td>
                    <td className="py-3 px-6 text-right font-mono text-xs tabular-nums text-slate-700">
                      {formatShortDuration(m.totalTrackedSeconds)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
