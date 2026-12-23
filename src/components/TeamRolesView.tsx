import { useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import {
  deleteDepartment,
  deleteEmployee,
  loadWorkspaceUsers,
  saveDepartment,
  saveEmployee,
  updateUserRole,
} from '../lib/dataService';
import {
  computeEmployeeMetrics,
  formatShortDuration,
  type EmployeeWorkloadMetrics,
} from '../lib/format';
import type {
  Department,
  Employee,
  PrivateContact,
  Ticket,
  UserProfile,
  UserRole,
} from '../types';

interface TeamRolesViewProps {
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  departments: Department[];
  tickets: Ticket[];
  nowMs: number;
  currentUid: string;
  isManager: boolean;
  loading: boolean;
  showNewEmployeeModal: boolean;
  onSetShowNewEmployeeModal: (open: boolean) => void;
  onRefreshDirectory: () => Promise<void>;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function TeamRolesView({
  employees,
  employeeContacts,
  departments,
  tickets,
  nowMs,
  currentUid,
  isManager,
  loading,
  showNewEmployeeModal,
  onSetShowNewEmployeeModal,
  onRefreshDirectory,
  onNotify,
}: TeamRolesViewProps) {
  const [subTab, setSubTab] = useState<'employees' | 'departments' | 'accounts'>('employees');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  // Employee modal state
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const [empName, setEmpName] = useState('');
  const [empGmail, setEmpGmail] = useState('');
  const [empSms, setEmpSms] = useState('');
  const [empRole, setEmpRole] = useState<UserRole>('staff');
  const [empDept, setEmpDept] = useState('');
  const [empTitle, setEmpTitle] = useState('');
  const [empLinkedUid, setEmpLinkedUid] = useState('');
  const [empActive, setEmpActive] = useState(true);
  const [savingEmp, setSavingEmp] = useState(false);

  // Department modal state
  const [showDeptModal, setShowDeptModal] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptLead, setDeptLead] = useState('');
  const [savingDept, setSavingDept] = useState(false);

  const deptMap = new Map(departments.map((d) => [d.id, d.name]));

  const metricsByEmpId = useMemo(() => {
    const map = new Map<string, EmployeeWorkloadMetrics>();
    if (!isManager) return map;
    for (const m of computeEmployeeMetrics(employees, tickets, nowMs)) {
      map.set(m.employee.id, m);
    }
    return map;
  }, [isManager, employees, tickets, nowMs]);

  useEffect(() => {
    if (!isManager) return;
    if (subTab === 'accounts' || showNewEmployeeModal || editingEmp) {
      setLoadingUsers(true);
      void loadWorkspaceUsers()
        .then(setUsers)
        .catch(() => {})
        .finally(() => setLoadingUsers(false));
    }
  }, [isManager, subTab, showNewEmployeeModal, editingEmp]);

  const openEditEmployee = (emp: Employee) => {
    const contact = employeeContacts[emp.id];
    setEditingEmp(emp);
    setEmpName(emp.name);
    setEmpGmail(contact?.gmail || '');
    setEmpSms(contact?.smsNumber || '');
    setEmpRole(emp.role);
    setEmpDept(emp.departmentId);
    setEmpTitle(emp.jobTitle);
    setEmpLinkedUid(emp.linkedUid);
    setEmpActive(emp.active);
  };

  const resetEmpModal = () => {
    setEditingEmp(null);
    setEmpName('');
    setEmpGmail('');
    setEmpSms('');
    setEmpRole('staff');
    setEmpDept('');
    setEmpTitle('');
    setEmpLinkedUid('');
    setEmpActive(true);
    onSetShowNewEmployeeModal(false);
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmp(true);
    try {
      await saveEmployee(currentUid, {
        id: editingEmp?.id,
        name: empName,
        gmail: empGmail,
        previousGmail: editingEmp ? employeeContacts[editingEmp.id]?.gmail : undefined,
        smsNumber: empSms,
        role: empRole,
        departmentId: empDept,
        jobTitle: empTitle,
        active: empActive,
        linkedUid: empLinkedUid,
      });
      await onRefreshDirectory();
      resetEmpModal();
      onNotify('success', editingEmp ? 'Employee updated.' : 'Employee added with Gmail & SMS contact details.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save employee.');
    } finally {
      setSavingEmp(false);
    }
  };

  const handleDeleteEmployee = async (emp: Employee) => {
    try {
      await deleteEmployee(emp.id, employeeContacts[emp.id]?.gmail);
      await onRefreshDirectory();
      onNotify('info', `Removed ${emp.name}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to remove employee.');
    }
  };

  const openNewDept = () => {
    setEditingDept(null);
    setDeptName('');
    setDeptDesc('');
    setDeptLead('');
    setShowDeptModal(true);
  };

  const openEditDept = (dept: Department) => {
    setEditingDept(dept);
    setDeptName(dept.name);
    setDeptDesc(dept.description);
    setDeptLead(dept.leadEmployeeId);
    setShowDeptModal(true);
  };

  const handleSaveDept = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDept(true);
    try {
      await saveDepartment(currentUid, {
        id: editingDept?.id,
        name: deptName,
        description: deptDesc,
        leadEmployeeId: deptLead,
      });
      await onRefreshDirectory();
      setShowDeptModal(false);
      onNotify('success', editingDept ? 'Department updated.' : 'Department created.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save department.');
    } finally {
      setSavingDept(false);
    }
  };

  const handleDeleteDept = async (dept: Department) => {
    try {
      await deleteDepartment(dept.id);
      await onRefreshDirectory();
      onNotify('info', `Deleted ${dept.name}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete department.');
    }
  };

  const handleAccountRoleChange = async (u: UserProfile, nextRole: UserRole) => {
    try {
      await updateUserRole(u.uid, {
        role: nextRole,
        departmentId: u.departmentId,
        jobTitle: u.jobTitle,
      });
      setUsers((prev) => prev.map((x) => (x.uid === u.uid ? { ...x, role: nextRole } : x)));
      onNotify('success', `Updated ${u.displayName} role to ${nextRole}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update role.');
    }
  };

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-5">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setSubTab('employees')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'employees' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Employees ({employees.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('departments')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'departments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Departments ({departments.length})
          </button>
          {isManager ? (
            <button
              type="button"
              onClick={() => setSubTab('accounts')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'accounts' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign-In Access
            </button>
          ) : null}
        </div>

        {isManager && subTab === 'departments' ? (
          <button
            type="button"
            onClick={openNewDept}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Department
          </button>
        ) : null}
      </div>

      {/* Employees directory */}
      {subTab === 'employees' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {employees.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-800">No employees added yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Enter each employee&apos;s name, Gmail address, SMS number, department, and role to enable reminders.
              </p>
              {isManager ? (
                <button
                  type="button"
                  onClick={() => onSetShowNewEmployeeModal(true)}
                  className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add employee
                </button>
              ) : null}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-6 whitespace-nowrap">Employee</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Role &amp; Team</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Gmail</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">SMS Number</th>
                    {isManager ? (
                      <>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Open</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Overdue</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Done</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Avg Turnaround</th>
                        <th className="py-2.5 px-6 text-right whitespace-nowrap">Actions</th>
                      </>
                    ) : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {employees.map((emp) => {
                    const contact = employeeContacts[emp.id];
                    const deptName = deptMap.get(emp.departmentId) || 'Unassigned';
                    const metrics = metricsByEmpId.get(emp.id);
                    return (
                      <tr key={emp.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 px-6">
                          <div className="font-medium text-slate-900">{emp.name}</div>
                          <div className="text-xs text-slate-500">{emp.jobTitle || 'Team Member'}</div>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <div className="font-medium text-slate-800 capitalize">{emp.role}</div>
                          <div className="text-slate-500">{deptName}</div>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {contact?.gmail || (isManager ? '—' : 'Private')}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          {contact?.smsNumber || (isManager ? '—' : 'Private')}
                        </td>
                        {isManager ? (
                          <>
                            <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-800 whitespace-nowrap">
                              {metrics ? metrics.active + metrics.review : 0}
                            </td>
                            <td
                              className={`py-3 px-3 text-right font-mono text-xs tabular-nums whitespace-nowrap ${
                                metrics && metrics.overdue > 0
                                  ? 'text-red-700 font-semibold'
                                  : 'text-slate-400'
                              }`}
                            >
                              {metrics?.overdue ?? 0}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-emerald-700 whitespace-nowrap">
                              {metrics?.completed ?? 0}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                              {metrics ? formatShortDuration(metrics.avgTurnaroundSeconds) : '—'}
                            </td>
                            <td className="py-3 px-6 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditEmployee(emp)}
                                className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-100"
                                title="Edit employee"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteEmployee(emp)}
                                className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                                title="Remove employee"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                          </>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : subTab === 'departments' ? (
        /* Departments list */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {departments.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-800">No departments yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Create teams like Engineering, Design, or Operations to group employees and auto-route phases.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {departments.map((d) => {
                const count = employees.filter((e) => e.departmentId === d.id).length;
                const lead = employees.find((e) => e.id === d.leadEmployeeId)?.name;
                return (
                  <div key={d.id} className="px-6 py-4 flex items-start justify-between gap-4 hover:bg-slate-50/70">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">{d.name}</h3>
                        <span className="text-xs text-slate-500 tabular-nums">
                          · {count} {count === 1 ? 'member' : 'members'}
                        </span>
                        {lead ? <span className="text-xs text-slate-500">· Lead: {lead}</span> : null}
                      </div>
                      {d.description ? (
                        <p className="mt-1 text-xs text-slate-600">{d.description}</p>
                      ) : null}
                    </div>
                    {isManager ? (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditDept(d)}
                          className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-100"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDept(d)}
                          className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Signed-in Google Accounts RBAC management */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Signed-In Account Roles</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Promote or restrict Google accounts that have signed into this workspace.
            </p>
          </div>
          {loadingUsers ? (
            <div className="p-6 text-xs text-slate-500">Loading accounts...</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {users.map((u) => (
                <div key={u.uid} className="px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{u.displayName}</div>
                    <div className="text-xs text-slate-500 font-mono">{u.uid.slice(0, 14)}…</div>
                  </div>
                  <select
                    value={u.role}
                    onChange={(e) => void handleAccountRoleChange(u, e.target.value as UserRole)}
                    className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
                  >
                    <option value="staff">Staff</option>
                    <option value="manager">Manager</option>
                  </select>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Employee Modal */}
      {showNewEmployeeModal || editingEmp ? (
        <Modal
          title={editingEmp ? 'Edit Employee' : 'Add Employee'}
          subtitle="Gmail and SMS details power reminders. Signing in with this verified Gmail automatically links their account, role, department, and assigned tickets."
          onClose={resetEmpModal}
        >
          <form onSubmit={(e) => void handleSaveEmployee(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full name</label>
              <input
                type="text"
                required
                value={empName}
                onChange={(e) => setEmpName(e.target.value)}
                placeholder="e.g., Jordan Patel"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Gmail address</label>
                <input
                  type="email"
                  required
                  value={empGmail}
                  onChange={(e) => setEmpGmail(e.target.value)}
                  placeholder="name@gmail.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SMS number</label>
                <input
                  type="tel"
                  required
                  value={empSms}
                  onChange={(e) => setEmpSms(e.target.value)}
                  placeholder="+1 555-0192"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                <select
                  value={empRole}
                  onChange={(e) => setEmpRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="staff">Staff</option>
                  <option value="manager">Manager</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Department / Team</label>
                <select
                  value={empDept}
                  onChange={(e) => setEmpDept(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Unassigned</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Job title</label>
                <input
                  type="text"
                  value={empTitle}
                  onChange={(e) => setEmpTitle(e.target.value)}
                  placeholder="e.g., QA Specialist"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Link Google account (optional)
                </label>
                <select
                  value={empLinkedUid}
                  onChange={(e) => setEmpLinkedUid(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Not linked</option>
                  {users.map((u) => (
                    <option key={u.uid} value={u.uid}>{u.displayName}</option>
                  ))}
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={empActive}
                onChange={(e) => setEmpActive(e.target.checked)}
              />
              Active for ticket and phase assignments
            </label>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={resetEmpModal}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEmp}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {savingEmp ? 'Saving...' : editingEmp ? 'Save Changes' : 'Add Employee'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* Add / Edit Department Modal */}
      {showDeptModal ? (
        <Modal
          title={editingDept ? 'Edit Department' : 'Create Department'}
          onClose={() => setShowDeptModal(false)}
        >
          <form onSubmit={(e) => void handleSaveDept(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Department name</label>
              <input
                type="text"
                required
                value={deptName}
                onChange={(e) => setDeptName(e.target.value)}
                placeholder="e.g., Engineering"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={deptDesc}
                onChange={(e) => setDeptDesc(e.target.value)}
                placeholder="Scope and responsibilities..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Team lead (optional)</label>
              <select
                value={deptLead}
                onChange={(e) => setDeptLead(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">None</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                ))}
              </select>
            </div>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeptModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingDept}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {savingDept ? 'Saving...' : 'Save Department'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
