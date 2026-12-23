import { useState } from 'react';
import { ArrowRight, BookmarkPlus, ChevronRight, Play, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import {
  createGoalWithPhases,
  deleteGoal,
  deleteGoalTemplate,
  launchDraftGoal,
  manualAdvancePhase,
  saveGoalTemplate,
} from '../lib/dataService';
import {
  autoDispatchIfConfigured,
  type ProviderStatus,
} from '../lib/dispatchService';
import { PHASE_STATUS_META } from '../lib/format';
import type {
  AdvanceOnMode,
  AutoAssignMode,
  Department,
  Employee,
  Goal,
  GoalPhase,
  GoalTemplate,
  PrivateContact,
  Ticket,
} from '../types';

interface GoalsViewProps {
  goals: Goal[];
  phasesByGoal: Record<string, GoalPhase[]>;
  goalTemplates: GoalTemplate[];
  tickets: Ticket[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  departments: Department[];
  currentUid: string;
  actorName: string;
  isManager: boolean;
  providerStatus: ProviderStatus;
  loading: boolean;
  showNewModal: boolean;
  onSetShowNewModal: (open: boolean) => void;
  onRefreshTemplates: () => Promise<void>;
  onOpenTicket: (ticket: Ticket) => void;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

interface DraftPhaseRow {
  code: string;
  title: string;
  instructions: string;
  departmentId: string;
  assignedEmployeeId: string;
  deadlineDays: number;
}

function defaultPhases(): DraftPhaseRow[] {
  return [
    { code: '1.1', title: 'Discovery & Scope', instructions: 'Outline requirements and confirm deliverables.', departmentId: '', assignedEmployeeId: '', deadlineDays: 2 },
    { code: '1.2', title: 'Design & Specs', instructions: 'Prepare screen layouts and component details.', departmentId: '', assignedEmployeeId: '', deadlineDays: 3 },
    { code: '1.3', title: 'Core Build', instructions: 'Implement primary workflows and data integration.', departmentId: '', assignedEmployeeId: '', deadlineDays: 4 },
    { code: '1.4', title: 'QA & Testing', instructions: 'Verify permissions, reminders, and edge cases.', departmentId: '', assignedEmployeeId: '', deadlineDays: 2 },
    { code: '1.5', title: 'Launch & Handoff', instructions: 'Publish documentation and notify team.', departmentId: '', assignedEmployeeId: '', deadlineDays: 2 },
  ];
}

export function GoalsView({
  goals,
  phasesByGoal,
  goalTemplates,
  tickets,
  employees,
  employeeContacts,
  departments,
  currentUid,
  actorName,
  isManager,
  providerStatus,
  loading,
  showNewModal,
  onSetShowNewModal,
  onRefreshTemplates,
  onOpenTicket,
  onNotify,
}: GoalsViewProps) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [autoAssignMode, setAutoAssignMode] = useState<AutoAssignMode>('handoff');
  const [advanceOn, setAdvanceOn] = useState<AdvanceOnMode>('submit');
  const [launchNow, setLaunchNow] = useState(true);
  const [draftPhases, setDraftPhases] = useState<DraftPhaseRow[]>(defaultPhases);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const deptMap = new Map(departments.map((d) => [d.id, d.name]));
  const ticketMap = new Map(tickets.map((t) => [t.id, t]));

  const applyTemplate = (tplId: string) => {
    const tpl = goalTemplates.find((t) => t.id === tplId);
    if (!tpl) return;
    setAutoAssignMode(tpl.autoAssignMode);
    setAdvanceOn(tpl.advanceOn);
    setDraftPhases(
      tpl.phases.map((p) => ({
        code: p.code,
        title: p.title,
        instructions: p.instructions,
        departmentId,
        assignedEmployeeId: '',
        deadlineDays: p.deadlineDays,
      }))
    );
    onNotify('info', `Loaded template "${tpl.name}".`);
  };

  const updatePhaseRow = (idx: number, patch: Partial<DraftPhaseRow>) => {
    setDraftPhases((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addPhaseRow = () => {
    setDraftPhases((prev) => [
      ...prev,
      {
        code: `1.${prev.length + 1}`,
        title: '',
        instructions: '',
        departmentId,
        assignedEmployeeId: '',
        deadlineDays: 2,
      },
    ]);
  };

  const removePhaseRow = (idx: number) => {
    setDraftPhases((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      onNotify('error', 'Goal title is required.');
      return;
    }
    const validPhases = draftPhases.filter((p) => p.title.trim().length > 0);
    if (validPhases.length === 0) {
      onNotify('error', 'Add at least one sub-goal phase with a title.');
      return;
    }
    setSaving(true);
    try {
      const { launchedDispatch } = await createGoalWithPhases({
        actorUid: currentUid,
        actorName,
        title,
        objective,
        departmentId,
        autoAssignMode,
        advanceOn,
        launchNow,
        phases: validPhases,
        employees,
        employeeContacts,
      });
      setTitle('');
      setObjective('');
      setDepartmentId('');
      setAutoAssignMode('handoff');
      setAdvanceOn('submit');
      setLaunchNow(true);
      setDraftPhases(defaultPhases());
      onSetShowNewModal(false);
      if (launchedDispatch) {
        const res = await autoDispatchIfConfigured({
          status: providerStatus,
          request: launchedDispatch,
          actorUid: currentUid,
          actorName,
        });
        onNotify(
          res ? res.tone : 'success',
          res
            ? `Goal created & Phase ${launchedDispatch.phaseLabel} launched. ${res.text}`
            : `Goal created and Phase ${launchedDispatch.phaseLabel} ticket + reminders queued.`
        );
      } else {
        onNotify(
          'success',
          launchNow
            ? 'Goal created and Phase 1.1 ticket launched.'
            : 'Draft goal saved.'
        );
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create goal.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAsTemplate = async (goal: Goal, phases: GoalPhase[]) => {
    if (phases.length === 0) return;
    setBusyId(`tpl_${goal.id}`);
    try {
      await saveGoalTemplate(currentUid, {
        name: goal.title,
        description: goal.objective,
        autoAssignMode: goal.autoAssignMode,
        advanceOn: goal.advanceOn,
        phases: phases.map((p) => ({
          code: p.code,
          title: p.title,
          instructions: p.instructions,
          deadlineDays: p.deadlineDays,
        })),
      });
      await onRefreshTemplates();
      onNotify('success', `Saved "${goal.title}" as a reusable goal template.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save template.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteTemplate = async (tpl: GoalTemplate) => {
    try {
      await deleteGoalTemplate(tpl.id);
      await onRefreshTemplates();
      onNotify('info', `Deleted template "${tpl.name}".`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete template.');
    }
  };

  const handleLaunch = async (goal: Goal, phases: GoalPhase[]) => {
    const first = phases[0];
    if (!first) return;
    setBusyId(goal.id);
    try {
      const launchedDispatch = await launchDraftGoal({
        actorUid: currentUid,
        actorName,
        goal,
        firstPhase: first,
        employees,
        employeeContacts,
      });
      if (launchedDispatch) {
        const res = await autoDispatchIfConfigured({
          status: providerStatus,
          request: launchedDispatch,
          actorUid: currentUid,
          actorName,
        });
        onNotify(
          res ? res.tone : 'success',
          res
            ? `Launched ${goal.title} (Phase ${first.code}). ${res.text}`
            : `Launched ${goal.title}. Phase ${first.code} assigned and reminders queued.`
        );
      } else {
        onNotify('success', `Launched ${goal.title}. Phase ${first.code} created.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to launch goal.');
    } finally {
      setBusyId(null);
    }
  };

  const handleManualAdvance = async (goal: Goal, phase: GoalPhase) => {
    setBusyId(phase.id);
    try {
      const res = await manualAdvancePhase({
        actorUid: currentUid,
        actorName,
        goalId: goal.id,
        phase,
        employees,
        employeeContacts,
      });
      if (res.advancedToLabel) {
        let suffix = '';
        if (res.launchedDispatch) {
          const disp = await autoDispatchIfConfigured({
            status: providerStatus,
            request: res.launchedDispatch,
            actorUid: currentUid,
            actorName,
          });
          if (disp) suffix = ` ${disp.text}`;
        }
        onNotify(
          'success',
          `Completed Phase ${phase.code} and auto-assigned Phase ${res.advancedToLabel}.${suffix}`
        );
      } else {
        onNotify('success', `Goal "${goal.title}" completed!`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to advance phase.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteGoal = async (goal: Goal, phases: GoalPhase[]) => {
    setBusyId(goal.id);
    try {
      await deleteGoal(goal.id, phases.map((p) => p.id));
      onNotify('info', 'Goal removed.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete goal.');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      {/* Reusable Templates Bar */}
      {goalTemplates.length > 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl px-5 py-4">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="text-xs font-semibold text-slate-700">Reusable Goal Templates</h2>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {goalTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="inline-flex items-center gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs"
              >
                <span className="font-medium text-slate-900">{tpl.name}</span>
                <span className="text-slate-500 font-mono tabular-nums">
                  · {tpl.phases.length} phases
                </span>
                {isManager ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTitle('');
                        setObjective(tpl.description);
                        setAutoAssignMode(tpl.autoAssignMode);
                        setAdvanceOn(tpl.advanceOn);
                        setDraftPhases(
                          tpl.phases.map((p) => ({
                            code: p.code,
                            title: p.title,
                            instructions: p.instructions,
                            departmentId: '',
                            assignedEmployeeId: '',
                            deadlineDays: p.deadlineDays,
                          }))
                        );
                        onSetShowNewModal(true);
                      }}
                      className="text-[#1D4ED8] hover:text-[#1E40AF] font-medium ml-1"
                    >
                      Use
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteTemplate(tpl)}
                      title="Delete template"
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {goals.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">No phased goals created yet</p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            Set a main company objective with ordered sub-goals (1.1 through 1.5). As each phase finishes, TaskFlow automatically moves the same member forward or hands off to the next assignee.
          </p>
          {isManager ? (
            <button
              type="button"
              onClick={() => onSetShowNewModal(true)}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
            >
              <Plus className="w-3.5 h-3.5" />
              Create phased goal
            </button>
          ) : null}
        </div>
      ) : (
        goals.map((goal) => {
          const phases = phasesByGoal[goal.id] ?? [];
          const pct =
            goal.totalPhases > 0
              ? Math.round((goal.completedPhases / goal.totalPhases) * 100)
              : 0;

          return (
            <section key={goal.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700 capitalize">{goal.status}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {goal.autoAssignMode === 'handoff'
                        ? 'Auto handoff to next member'
                        : 'Same member advances'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {goal.advanceOn === 'submit'
                        ? 'Advances on work done confirmation'
                        : 'Advances on manager approval'}
                    </span>
                    {deptMap.get(goal.departmentId) ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{deptMap.get(goal.departmentId)}</span>
                      </>
                    ) : null}
                  </div>
                  <h2 className="mt-1 text-lg font-semibold text-slate-900">{goal.title}</h2>
                  {goal.objective ? (
                    <p className="mt-1 text-sm text-slate-600 max-w-2xl">{goal.objective}</p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="text-right mr-1">
                    <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {goal.completedPhases} / {goal.totalPhases} ({pct}%)
                    </div>
                    <div className="mt-1.5 h-1.5 w-28 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#1D4ED8] rounded-full transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  {isManager ? (
                    <button
                      type="button"
                      disabled={busyId === `tpl_${goal.id}`}
                      onClick={() => void handleSaveAsTemplate(goal, phases)}
                      title="Save as reusable template"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Save Template
                    </button>
                  ) : null}
                  {isManager && goal.status === 'draft' && phases.length > 0 ? (
                    <button
                      type="button"
                      disabled={busyId === goal.id}
                      onClick={() => void handleLaunch(goal, phases)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Launch {phases[0].code}
                    </button>
                  ) : null}
                  {isManager ? (
                    <button
                      type="button"
                      disabled={busyId === goal.id}
                      onClick={() => void handleDeleteGoal(goal, phases)}
                      title="Delete goal"
                      className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  ) : null}
                </div>
              </div>

              {/* Visual horizontal phase pipeline */}
              {phases.length > 0 ? (
                <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/40 overflow-x-auto">
                  <div className="flex items-stretch gap-2 min-w-max">
                    {phases.map((p, idx) => {
                      const pMeta = PHASE_STATUS_META[p.status];
                      const linkedTicket = p.ticketId ? ticketMap.get(p.ticketId) : undefined;
                      return (
                        <div key={p.id} className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={!linkedTicket}
                            onClick={() => linkedTicket && onOpenTicket(linkedTicket)}
                            className={`w-44 text-left p-3 rounded-lg border transition-colors ${pMeta.bgClass} ${pMeta.borderClass} ${
                              linkedTicket ? 'hover:border-[#1D4ED8] cursor-pointer' : 'cursor-default'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-mono font-semibold text-slate-900">{p.code}</span>
                              <span className={`font-medium ${pMeta.textClass}`}>{pMeta.label}</span>
                            </div>
                            <div className="mt-1 text-xs font-medium text-slate-900 truncate">{p.title}</div>
                            <div className="mt-0.5 text-xs text-slate-500 truncate">
                              {p.assignedEmployeeName || 'Unassigned'}
                            </div>
                          </button>
                          {idx < phases.length - 1 ? (
                            <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Detailed phase table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 bg-white text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-6 whitespace-nowrap">Phase</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Sub-Goal</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Assigned</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Window</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                      <th className="py-2.5 px-6 text-right whitespace-nowrap">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {phases.map((p) => {
                      const pMeta = PHASE_STATUS_META[p.status];
                      const linkedTicket = p.ticketId ? ticketMap.get(p.ticketId) : undefined;
                      const canAdvance =
                        isManager &&
                        (p.status === 'not_started' || p.status === 'working' || p.status === 'review');

                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3 px-6 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                            {p.code}
                          </td>
                          <td className="py-3 px-4 min-w-[200px]">
                            <div className="font-medium text-slate-900">{p.title}</div>
                            {p.instructions ? (
                              <div className="text-xs text-slate-500 truncate max-w-sm mt-0.5">
                                {p.instructions}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {p.assignedEmployeeName || 'Unassigned'}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                            {p.deadlineDays}d
                          </td>
                          <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${pMeta.textClass}`}>
                            {pMeta.label}
                          </td>
                          <td className="py-3 px-6 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-3">
                              {linkedTicket ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenTicket(linkedTicket)}
                                  className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF]"
                                >
                                  Ticket {linkedTicket.code}
                                </button>
                              ) : null}
                              {canAdvance ? (
                                <button
                                  type="button"
                                  disabled={busyId === p.id}
                                  onClick={() => void handleManualAdvance(goal, p)}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 disabled:opacity-50"
                                >
                                  Complete &amp; Next
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })
      )}

      {/* Create Goal Modal */}
      {showNewModal ? (
        <Modal
          title="Create Phased Goal"
          subtitle="Define the main objective and ordered sub-goals (1.1 to 1.5+). Completing a phase triggers the next automatically."
          maxWidthClass="max-w-3xl"
          onClose={() => onSetShowNewModal(false)}
        >
          <form onSubmit={(e) => void handleCreateGoal(e)} className="space-y-5">
            {goalTemplates.length > 0 ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Start from reusable template (optional)
                </label>
                <select
                  defaultValue=""
                  onChange={(e) => applyTemplate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Choose a saved template...</option>
                  {goalTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} ({tpl.phases.length} phases)
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Main goal title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Build Application Release 1"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Primary department</label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Cross-department</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Objective summary</label>
              <textarea
                rows={2}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="Describe the end goal these phases achieve..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-200">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Auto-assignment rule
                </label>
                <select
                  value={autoAssignMode}
                  onChange={(e) => setAutoAssignMode(e.target.value as AutoAssignMode)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="handoff">Handoff to next phase assignee / department member</option>
                  <option value="same_member">Same member automatically advances to next sub-phase</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Trigger advancement when
                </label>
                <select
                  value={advanceOn}
                  onChange={(e) => setAdvanceOn(e.target.value as AdvanceOnMode)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="submit">Work done button is confirmed (fastest)</option>
                  <option value="approve">Manager approves review</option>
                </select>
              </div>
            </div>

            <div className="space-y-2.5 pt-3 border-t border-slate-200">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-slate-800">Sub-goal Phases</div>
                <button
                  type="button"
                  onClick={addPhaseRow}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add phase
                </button>
              </div>

              <div className="space-y-2">
                {draftPhases.map((row, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center p-3 bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <input
                      type="text"
                      value={row.code}
                      onChange={(e) => updatePhaseRow(idx, { code: e.target.value })}
                      className="col-span-2 font-mono text-xs px-2 py-1.5 bg-white border border-slate-300 rounded"
                      aria-label="Phase code"
                    />
                    <input
                      type="text"
                      value={row.title}
                      onChange={(e) => updatePhaseRow(idx, { title: e.target.value })}
                      placeholder="Sub-goal title"
                      className="col-span-4 text-xs px-2.5 py-1.5 bg-white border border-slate-300 rounded"
                    />
                    <select
                      value={row.assignedEmployeeId}
                      onChange={(e) => updatePhaseRow(idx, { assignedEmployeeId: e.target.value })}
                      className="col-span-3 text-xs px-2 py-1.5 bg-white border border-slate-300 rounded"
                    >
                      <option value="">Auto-pick member</option>
                      {employees.filter((e) => e.active).map((emp) => (
                        <option key={emp.id} value={emp.id}>{emp.name}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={row.deadlineDays}
                      onChange={(e) =>
                        updatePhaseRow(idx, { deadlineDays: Math.max(1, Number(e.target.value) || 1) })
                      }
                      title="Deadline window in days"
                      className="col-span-2 font-mono text-xs px-2 py-1.5 bg-white border border-slate-300 rounded tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={draftPhases.length <= 1}
                      onClick={() => removePhaseRow(idx)}
                      className="col-span-1 flex justify-center text-slate-400 hover:text-red-600 disabled:opacity-30"
                      aria-label="Remove phase"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="text"
                      value={row.instructions}
                      onChange={(e) => updatePhaseRow(idx, { instructions: e.target.value })}
                      placeholder="Instructions for this phase..."
                      className="col-span-12 text-xs px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                    />
                  </div>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={launchNow}
                onChange={(e) => setLaunchNow(e.target.checked)}
                className="rounded border-slate-300"
              />
              Launch immediately (creates Phase {draftPhases[0]?.code || '1.1'} ticket &amp; dispatches Email/SMS reminders)
            </label>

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
                {saving ? 'Creating...' : launchNow ? 'Create & Launch Goal' : 'Save Draft Goal'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
