/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  getDocs,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  Bell,
  BookOpen,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Plus,
  Target,
  Ticket as TicketIcon,
  Users,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { db, handleFirestoreError, OperationType, ORG_ID } from './lib/firebase';
import {
  checkAlreadySeeded,
  DEFAULT_REMINDER_RULES,
  fetchEmployeeContacts,
  loadGoalTemplates,
  loadReminderRules,
  loadSampleWorkspace,
} from './lib/dataService';
import { fetchProviderStatus, type ProviderStatus } from './lib/dispatchService';
import { computeTicketNudgeReason } from './lib/format';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SignInScreen } from './components/SignInScreen';
import { ConfirmLinkView } from './components/ConfirmLinkView';
import { DashboardView } from './components/DashboardView';
import { TicketsView } from './components/TicketsView';
import { RemindersView } from './components/RemindersView';
import { GoalsView } from './components/GoalsView';
import { TeamRolesView } from './components/TeamRolesView';
import { AnnouncementsView } from './components/AnnouncementsView';
import { ResourcesView } from './components/ResourcesView';
import { TicketDrawer } from './components/TicketDrawer';
import { ToastHost } from './components/ToastHost';
import type {
  Announcement,
  AppTab,
  Department,
  Employee,
  Goal,
  GoalPhase,
  GoalTemplate,
  PrivateContact,
  Reminder,
  ReminderRules,
  ResourceItem,
  Ticket,
  ToastMessage,
} from './types';

const NAV_ITEMS: Array<{ key: AppTab; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'tickets', label: 'Tickets', icon: TicketIcon },
  { key: 'goals', label: 'Goals & Phases', icon: Target },
  { key: 'reminders', label: 'Reminders & Inbox', icon: Bell },
  { key: 'team', label: 'Team & Roles', icon: Users },
  { key: 'announcements', label: 'Announcements', icon: Megaphone },
  { key: 'resources', label: 'Resources', icon: BookOpen },
];

const TAB_TITLE: Record<AppTab, string> = {
  dashboard: 'Dashboard',
  tickets: 'Tickets',
  goals: 'Goals & Phases',
  reminders: 'Reminders & Inbox',
  team: 'Team & Roles',
  announcements: 'Announcements',
  resources: 'Resources',
};

function WorkspaceApp() {
  const {
    user,
    profile,
    authReady,
    isManager,
    autoLinkedEmployeeName,
    dismissAutoLinkedBanner,
    logOut,
  } = useAuth();
  const [confirmToken, setConfirmToken] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const fromUrl = new URLSearchParams(window.location.search).get('confirm')?.trim() || '';
    if (fromUrl) {
      try {
        window.sessionStorage.setItem('taskflow_pending_confirm', fromUrl);
      } catch {
        // ignore storage errors
      }
      return fromUrl;
    }
    try {
      return window.sessionStorage.getItem('taskflow_pending_confirm')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [confirmAction, setConfirmAction] = useState<'start' | 'done' | ''>(() => {
    if (typeof window === 'undefined') return '';
    const raw = new URLSearchParams(window.location.search).get('action');
    if (raw === 'start' || raw === 'done') {
      try {
        window.sessionStorage.setItem('taskflow_pending_action', raw);
      } catch {
        // ignore storage errors
      }
      return raw;
    }
    try {
      const saved = window.sessionStorage.getItem('taskflow_pending_action');
      return saved === 'start' || saved === 'done' ? saved : '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const urlToken = params.get('confirm')?.trim() || '';
      const urlAction = params.get('action');
      if (urlToken) {
        setConfirmToken(urlToken);
        try {
          window.sessionStorage.setItem('taskflow_pending_confirm', urlToken);
        } catch {
          // ignore
        }
      }
      if (urlAction === 'start' || urlAction === 'done') {
        setConfirmAction(urlAction);
        try {
          window.sessionStorage.setItem('taskflow_pending_action', urlAction);
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, []);

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Live operational state (onSnapshot, bounded)
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [phasesByGoal, setPhasesByGoal] = useState<Record<string, GoalPhase[]>>({});
  const [loadingLive, setLoadingLive] = useState(true);

  // Reference data (one-time getDocs + manual refresh)
  const [departments, setDepartments] = useState<Department[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeContacts, setEmployeeContacts] = useState<Record<string, PrivateContact>>({});
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [goalTemplates, setGoalTemplates] = useState<GoalTemplate[]>([]);
  const [reminderRules, setReminderRules] = useState<ReminderRules>(DEFAULT_REMINDER_RULES);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus>({
    sendgridConfigured: false,
    sendgridFromMasked: '',
    twilioConfigured: false,
    twilioFromMasked: '',
  });
  const [loadingRef, setLoadingRef] = useState(true);

  // Sample seed state (explicit button only)
  const [alreadySeeded, setAlreadySeeded] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // UI modals & drawers
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [showNewTicketModal, setShowNewTicketModal] = useState(false);
  const [showNewGoalModal, setShowNewGoalModal] = useState(false);
  const [showNewEmployeeModal, setShowNewEmployeeModal] = useState(false);
  const [showNewAnnouncementModal, setShowNewAnnouncementModal] = useState(false);
  const [showNewResourceModal, setShowNewResourceModal] = useState(false);

  // Live clock tick (only runs when a ticket is actively 'working')
  const [nowMs, setNowMs] = useState(Date.now());
  const hasWorkingTicket = useMemo(() => tickets.some((t) => t.status === 'working'), [tickets]);

  useEffect(() => {
    if (!hasWorkingTicket) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasWorkingTicket]);

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const notify = useCallback((tone: ToastMessage['tone'], text: string) => {
    const id = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const uid = user?.uid ?? '';
  const profileReady = Boolean(authReady && uid && profile);

  // Load reference collections once auth & profile are ready
  const refreshDirectory = useCallback(async () => {
    if (!uid || !profile) return;
    try {
      const [deptSnap, empSnap] = await Promise.all([
        getDocs(query(collection(db, 'departments'), where('orgId', '==', ORG_ID), limit(100))),
        getDocs(query(collection(db, 'employees'), where('orgId', '==', ORG_ID), limit(150))),
      ]);
      const nextDepts = deptSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<Department, 'id'>) })
      );
      const nextEmps = empSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<Employee, 'id'>) })
      );
      setDepartments(nextDepts);
      setEmployees(nextEmps);
      const contacts = await fetchEmployeeContacts(nextEmps, profile.role === 'manager', uid);
      setEmployeeContacts(contacts);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'employees');
    }
  }, [uid, profile]);

  const refreshAnnouncements = useCallback(async () => {
    if (!uid || !profile) return;
    try {
      const snap = await getDocs(
        query(collection(db, 'announcements'), where('orgId', '==', ORG_ID), limit(50))
      );
      setAnnouncements(
        snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Announcement, 'id'>) }))
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'announcements');
    }
  }, [uid, profile]);

  const refreshResources = useCallback(async () => {
    if (!uid || !profile) return;
    try {
      const snap = await getDocs(
        query(collection(db, 'resources'), where('orgId', '==', ORG_ID), limit(100))
      );
      setResources(
        snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ResourceItem, 'id'>) }))
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'resources');
    }
  }, [uid, profile]);

  const refreshTemplates = useCallback(async () => {
    if (!uid || !profile) return;
    try {
      const list = await loadGoalTemplates();
      setGoalTemplates(list);
    } catch {
      // Optional template list failure does not block workspace
    }
  }, [uid, profile]);

  const refreshReminderRules = useCallback(async () => {
    if (!uid || !profile) return;
    try {
      const next = await loadReminderRules();
      setReminderRules(next);
    } catch {
      // Fall back to defaults
    }
  }, [uid, profile]);

  const refreshProviderStatus = useCallback(async () => {
    if (!uid || !profile || !isManager) return;
    const status = await fetchProviderStatus();
    setProviderStatus(status);
  }, [uid, profile, isManager]);

  useEffect(() => {
    if (!profileReady) return;
    setLoadingRef(true);
    void Promise.all([
      refreshDirectory(),
      refreshAnnouncements(),
      refreshResources(),
      refreshTemplates(),
      refreshReminderRules(),
      isManager ? refreshProviderStatus() : Promise.resolve(),
      isManager ? checkAlreadySeeded().then(setAlreadySeeded) : Promise.resolve(),
    ]).finally(() => setLoadingRef(false));
  }, [
    profileReady,
    isManager,
    refreshDirectory,
    refreshAnnouncements,
    refreshResources,
    refreshTemplates,
    refreshReminderRules,
    refreshProviderStatus,
  ]);

  const staffEmployeeId = profile?.employeeId ?? '';

  // Live Firestore subscriptions (RBAC-scoped queries)
  useEffect(() => {
    if (!profileReady) return;
    setLoadingLive(true);

    const ticketsQuery = isManager
      ? query(collection(db, 'tickets'), where('orgId', '==', ORG_ID), limit(100))
      : staffEmployeeId
      ? query(
          collection(db, 'tickets'),
          where('orgId', '==', ORG_ID),
          where('assigneeId', '==', staffEmployeeId),
          limit(100)
        )
      : query(
          collection(db, 'tickets'),
          where('orgId', '==', ORG_ID),
          where('assigneeUid', '==', uid),
          limit(100)
        );

    const remindersQuery = isManager
      ? query(collection(db, 'reminders'), where('orgId', '==', ORG_ID), limit(150))
      : staffEmployeeId
      ? query(
          collection(db, 'reminders'),
          where('orgId', '==', ORG_ID),
          where('recipientId', '==', staffEmployeeId),
          limit(100)
        )
      : query(
          collection(db, 'reminders'),
          where('orgId', '==', ORG_ID),
          where('recipientUid', '==', uid),
          limit(100)
        );

    const goalsQuery = query(collection(db, 'goals'), where('orgId', '==', ORG_ID), limit(30));

    let readyFlags = { t: false, r: false, g: false };
    const markReady = (k: 't' | 'r' | 'g') => {
      readyFlags = { ...readyFlags, [k]: true };
      if (readyFlags.t && readyFlags.r && readyFlags.g) setLoadingLive(false);
    };

    const unsubTickets = onSnapshot(
      ticketsQuery,
      (snap) => {
        const items = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Ticket, 'id'>) }))
          .sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
        setTickets(items);
        markReady('t');
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tickets')
    );

    const unsubReminders = onSnapshot(
      remindersQuery,
      (snap) => {
        const items = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Reminder, 'id'>) }))
          .sort((a, b) => {
            const ta = a.createdAt?.toMillis?.() ?? 0;
            const tb = b.createdAt?.toMillis?.() ?? 0;
            return tb - ta;
          });
        setReminders(items);
        markReady('r');
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'reminders')
    );

    const unsubGoals = onSnapshot(
      goalsQuery,
      (snap) => {
        const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Goal, 'id'>) }));
        setGoals(items);
        markReady('g');
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'goals')
    );

    return () => {
      unsubTickets();
      unsubReminders();
      unsubGoals();
    };
  }, [profileReady, isManager, uid, staffEmployeeId]);

  // Subscribe to phases for visible goals
  const goalIdsKey = useMemo(() => goals.map((g) => g.id).sort().join(','), [goals]);
  useEffect(() => {
    if (!profileReady || !goalIdsKey) {
      setPhasesByGoal({});
      return;
    }
    const ids = goalIdsKey.split(',');
    const unsubs = ids.map((goalId) =>
      onSnapshot(
        query(
          collection(db, 'goals', goalId, 'phases'),
          where('orgId', '==', ORG_ID),
          limit(50)
        ),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<GoalPhase, 'id'>) }))
            .sort((a, b) => a.order - b.order);
          setPhasesByGoal((prev) => ({ ...prev, [goalId]: list }));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `goals/${goalId}/phases`)
      )
    );
    return () => unsubs.forEach((u) => u());
  }, [profileReady, goalIdsKey]);

  const handleLoadSample = async () => {
    if (!uid || !profile) return;
    setSeeding(true);
    try {
      await loadSampleWorkspace(uid, profile.displayName);
      setAlreadySeeded(true);
      await Promise.all([
        refreshDirectory(),
        refreshAnnouncements(),
        refreshResources(),
        refreshTemplates(),
        refreshReminderRules(),
      ]);
      notify('success', 'Sample workspace loaded with 3 teams, a 5-phase goal, template, and live reminders.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Unable to load sample workspace.');
    } finally {
      setSeeding(false);
    }
  };

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.id === selectedTicketId) ?? null,
    [tickets, selectedTicketId]
  );

  const pendingReminderCount = useMemo(
    () => reminders.filter((r) => r.deliveryStatus === 'sent').length,
    [reminders]
  );

  const nudgeCount = useMemo(
    () => tickets.filter((t) => computeTicketNudgeReason(t, reminderRules, nowMs) !== null).length,
    [tickets, reminderRules, nowMs]
  );

  // Loading auth gate
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-sm text-slate-500">Loading workspace...</div>
      </div>
    );
  }

  // Unauthenticated gate
  if (!user || !profile) {
    return <SignInScreen hasConfirmToken={Boolean(confirmToken)} />;
  }

  // Standalone confirmation link route (?confirm=<token>)
  if (confirmToken) {
    return (
      <>
        <ConfirmLinkView
          token={confirmToken}
          initialAction={confirmAction}
          employees={employees}
          employeeContacts={employeeContacts}
          onBackToWorkspace={() => {
            setConfirmToken('');
            setConfirmAction('');
            try {
              window.sessionStorage.removeItem('taskflow_pending_confirm');
              window.sessionStorage.removeItem('taskflow_pending_action');
            } catch {
              // ignore storage errors
            }
            window.history.replaceState({}, '', window.location.pathname);
          }}
          onNotify={notify}
        />
        <ToastHost toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      </>
    );
  }

  // Contextual single primary CTA in top header
  const renderPrimaryAction = () => {
    if (!isManager) return null;
    if (activeTab === 'dashboard' || activeTab === 'tickets') {
      return (
        <button
          type="button"
          onClick={() => {
            setActiveTab('tickets');
            setShowNewTicketModal(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          New Ticket
        </button>
      );
    }
    if (activeTab === 'goals') {
      return (
        <button
          type="button"
          onClick={() => setShowNewGoalModal(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          New Goal
        </button>
      );
    }
    if (activeTab === 'team') {
      return (
        <button
          type="button"
          onClick={() => setShowNewEmployeeModal(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Employee
        </button>
      );
    }
    if (activeTab === 'announcements') {
      return (
        <button
          type="button"
          onClick={() => setShowNewAnnouncementModal(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Post Notice
        </button>
      );
    }
    if (activeTab === 'resources') {
      return (
        <button
          type="button"
          onClick={() => setShowNewResourceModal(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Resource
        </button>
      );
    }
    return null;
  };


  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Mobile sidebar backdrop */}
      {mobileMenuOpen ? (
        <div
          className="fixed inset-0 z-40 bg-slate-900/30 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      ) : null}

      {/* Left sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-[248px] shrink-0 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200 shrink-0">
          <span className="font-[Plus_Jakarta_Sans] text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            TaskFlow
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-400 hover:text-slate-700"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setActiveTab(item.key);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-[#1D4ED8]'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.key === 'reminders' && pendingReminderCount > 0 ? (
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    {pendingReminderCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-900 truncate">{profile.displayName}</div>
              <div className="text-xs text-slate-500 capitalize">
                {profile.role} · {user.email?.split('@')[0]}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logOut()}
              title="Sign out"
              className="p-2 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean single-row top header bar */}
        <header className="sticky top-0 z-30 h-14 sm:h-16 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 lg:gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 hover:bg-slate-100 rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base font-semibold text-slate-900 truncate whitespace-nowrap">
              {TAB_TITLE[activeTab]}
            </h1>
          </div>

          <div className="shrink-0">{renderPrimaryAction()}</div>
        </header>

        {/* Active view */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-4 sm:py-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {autoLinkedEmployeeName ? (
            <div className="mb-5 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-4">
              <div className="text-xs text-emerald-900">
                <span className="font-semibold">Account auto-linked.</span>{' '}
                Your verified Gmail matched employee profile <span className="font-medium">{autoLinkedEmployeeName}</span>. Your assigned tickets and reminders are now synced.
              </div>
              <button
                type="button"
                onClick={dismissAutoLinkedBanner}
                className="p-1 text-emerald-700 hover:bg-emerald-100 rounded"
                aria-label="Dismiss message"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : null}

          {activeTab === 'dashboard' ? (
            <DashboardView
              tickets={tickets}
              reminders={reminders}
              goals={goals}
              employees={employees}
              departments={departments}
              announcements={announcements}
              nowMs={nowMs}
              nudgeCount={nudgeCount}
              isManager={isManager}
              loading={loadingLive || loadingRef}
              alreadySeeded={alreadySeeded}
              seeding={seeding}
              onLoadSample={() => void handleLoadSample()}
              onOpenTicket={(t) => setSelectedTicketId(t.id)}
              onOpenNewTicket={() => {
                setActiveTab('tickets');
                setShowNewTicketModal(true);
              }}
              onNavigate={setActiveTab}
            />
          ) : null}

          {activeTab === 'tickets' ? (
            <TicketsView
              tickets={tickets}
              reminders={reminders}
              employees={employees}
              employeeContacts={employeeContacts}
              departments={departments}
              currentUid={uid}
              currentEmployeeId={profile.employeeId}
              actorName={profile.displayName}
              isManager={isManager}
              providerStatus={providerStatus}
              nowMs={nowMs}
              loading={loadingLive}
              showNewModal={showNewTicketModal}
              onSetShowNewModal={setShowNewTicketModal}
              onOpenTicket={(t) => setSelectedTicketId(t.id)}
              onNotify={notify}
            />
          ) : null}

          {activeTab === 'goals' ? (
            <GoalsView
              goals={goals}
              phasesByGoal={phasesByGoal}
              goalTemplates={goalTemplates}
              tickets={tickets}
              employees={employees}
              employeeContacts={employeeContacts}
              departments={departments}
              currentUid={uid}
              actorName={profile.displayName}
              isManager={isManager}
              providerStatus={providerStatus}
              loading={loadingLive}
              showNewModal={showNewGoalModal}
              onSetShowNewModal={setShowNewGoalModal}
              onRefreshTemplates={refreshTemplates}
              onOpenTicket={(t) => setSelectedTicketId(t.id)}
              onNotify={notify}
            />
          ) : null}

          {activeTab === 'reminders' ? (
            <RemindersView
              reminders={reminders}
              tickets={tickets}
              employees={employees}
              employeeContacts={employeeContacts}
              reminderRules={reminderRules}
              onUpdateReminderRules={setReminderRules}
              providerStatus={providerStatus}
              onRefreshProviderStatus={refreshProviderStatus}
              currentUid={uid}
              actorName={profile.displayName}
              isManager={isManager}
              nowMs={nowMs}
              loading={loadingLive}
              onOpenTicket={(t) => setSelectedTicketId(t.id)}
              onNotify={notify}
            />
          ) : null}

          {activeTab === 'team' ? (
            <TeamRolesView
              employees={employees}
              employeeContacts={employeeContacts}
              departments={departments}
              tickets={tickets}
              nowMs={nowMs}
              currentUid={uid}
              isManager={isManager}
              loading={loadingRef}
              showNewEmployeeModal={showNewEmployeeModal}
              onSetShowNewEmployeeModal={setShowNewEmployeeModal}
              onRefreshDirectory={refreshDirectory}
              onNotify={notify}
            />
          ) : null}

          {activeTab === 'announcements' ? (
            <AnnouncementsView
              announcements={announcements}
              departments={departments}
              employees={employees}
              employeeContacts={employeeContacts}
              providerStatus={providerStatus}
              currentUid={uid}
              currentEmployeeId={profile.employeeId}
              authorName={profile.displayName}
              isManager={isManager}
              loading={loadingRef}
              showNewModal={showNewAnnouncementModal}
              onSetShowNewModal={setShowNewAnnouncementModal}
              onRefresh={refreshAnnouncements}
              onNotify={notify}
            />
          ) : null}

          {activeTab === 'resources' ? (
            <ResourcesView
              resources={resources}
              departments={departments}
              currentUid={uid}
              isManager={isManager}
              loading={loadingRef}
              showNewModal={showNewResourceModal}
              onSetShowNewModal={setShowNewResourceModal}
              onRefresh={refreshResources}
              onNotify={notify}
            />
          ) : null}
        </main>
      </div>

      {/* Ticket slide-over detail drawer */}
      {selectedTicket ? (
        <TicketDrawer
          ticket={selectedTicket}
          reminders={reminders}
          employees={employees}
          employeeContacts={employeeContacts}
          departments={departments}
          currentUid={uid}
          actorName={profile.displayName}
          currentEmployeeId={profile.employeeId}
          isManager={isManager}
          providerStatus={providerStatus}
          nowMs={nowMs}
          onClose={() => setSelectedTicketId(null)}
          onNotify={notify}
        />
      ) : null}

      {/* Sticky mobile bottom navigation */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-sm border-t border-slate-200 px-2 pt-1.5 pb-safe"
      >
        <div className="grid grid-cols-5 gap-1">
          {[
            { key: 'dashboard' as const, label: 'Dashboard', icon: LayoutDashboard },
            { key: 'tickets' as const, label: 'Tickets', icon: TicketIcon },
            { key: 'goals' as const, label: 'Goals', icon: Target },
            { key: 'reminders' as const, label: 'Inbox', icon: Bell },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setActiveTab(item.key);
                  setMobileMenuOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 py-1.5 min-h-[44px] rounded-lg transition-colors ${
                  active ? 'text-[#1D4ED8] bg-blue-50/80' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span className="relative">
                  <Icon className="w-4.5 h-4.5" />
                  {item.key === 'reminders' && pendingReminderCount > 0 ? (
                    <span className="absolute -top-1 -right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-[#1D4ED8] text-white text-[9px] font-mono font-semibold flex items-center justify-center tabular-nums">
                      {pendingReminderCount > 9 ? '9+' : pendingReminderCount}
                    </span>
                  ) : null}
                </span>
                <span className="text-[10px] font-medium leading-none">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 min-h-[44px] rounded-lg transition-colors ${
              activeTab === 'team' || activeTab === 'announcements' || activeTab === 'resources'
                ? 'text-[#1D4ED8] bg-blue-50/80'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <Menu className="w-4.5 h-4.5" />
            <span className="text-[10px] font-medium leading-none">More</span>
          </button>
        </div>
      </nav>

      <ToastHost
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <WorkspaceApp />
      </AuthProvider>
    </ErrorBoundary>
  );
}
