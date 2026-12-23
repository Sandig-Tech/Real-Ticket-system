import { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { Check, CheckCircle2, Mail, Pencil, Pin, Plus, Send, Trash2, Users } from 'lucide-react';
import { Modal } from './Modal';
import { db, ORG_ID } from '../lib/firebase';
import {
  acknowledgeAnnouncement,
  deleteAnnouncement,
  recordAnnouncementBroadcast,
  saveAnnouncement,
} from '../lib/dataService';
import { broadcastAnnouncement, type ProviderStatus } from '../lib/dispatchService';
import { ANNOUNCEMENT_PRIORITY_META, formatDateTime } from '../lib/format';
import type {
  Announcement,
  AnnouncementAck,
  AnnouncementPriority,
  Department,
  Employee,
  PrivateContact,
} from '../types';

interface AnnouncementsViewProps {
  announcements: Announcement[];
  departments: Department[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  providerStatus: ProviderStatus;
  currentUid: string;
  currentEmployeeId: string;
  authorName: string;
  isManager: boolean;
  loading: boolean;
  showNewModal: boolean;
  onSetShowNewModal: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function AnnouncementsView({
  announcements,
  departments,
  employees,
  employeeContacts,
  providerStatus,
  currentUid,
  currentEmployeeId,
  authorName,
  isManager,
  loading,
  showNewModal,
  onSetShowNewModal,
  onRefresh,
  onNotify,
}: AnnouncementsViewProps) {
  const [deptFilter, setDeptFilter] = useState('all');
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [departmentId, setDepartmentId] = useState('all');
  const [priority, setPriority] = useState<AnnouncementPriority>('normal');
  const [pinned, setPinned] = useState(false);
  const [requireAck, setRequireAck] = useState(true);
  const [sendEmailNow, setSendEmailNow] = useState(false);
  const [sendSmsNow, setSendSmsNow] = useState(false);
  const [saving, setSaving] = useState(false);

  const [acksByAnn, setAcksByAnn] = useState<Record<string, AnnouncementAck[]>>({});
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [broadcastingId, setBroadcastingId] = useState<string | null>(null);
  const [receiptsTarget, setReceiptsTarget] = useState<Announcement | null>(null);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const sorted = useMemo(() => {
    return announcements
      .filter((a) => deptFilter === 'all' || a.departmentId === 'all' || a.departmentId === deptFilter)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [announcements, deptFilter]);

  const annIdsKey = useMemo(
    () => announcements.map((a) => a.id).sort().join(','),
    [announcements]
  );

  // Real-time read receipts subscription for visible announcements
  useEffect(() => {
    if (!annIdsKey) {
      setAcksByAnn({});
      return;
    }
    const ids = annIdsKey.split(',');
    const unsubs = ids.map((annId) =>
      onSnapshot(
        query(
          collection(db, 'announcements', annId, 'acks'),
          where('orgId', '==', ORG_ID),
          limit(150)
        ),
        (snap) => {
          const items = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<AnnouncementAck, 'id'>) }))
            .sort(
              (a, b) =>
                (b.acknowledgedAt?.toMillis?.() ?? 0) - (a.acknowledgedAt?.toMillis?.() ?? 0)
            );
          setAcksByAnn((prev) => ({ ...prev, [annId]: items }));
        },
        () => {
          // Leave existing state if unauthorized
        }
      )
    );
    return () => unsubs.forEach((u) => u());
  }, [annIdsKey]);

  const getTargetEmployees = (targetDeptId: string): Employee[] => {
    const active = employees.filter((e) => e.active);
    if (!targetDeptId || targetDeptId === 'all') return active;
    return active.filter((e) => e.departmentId === targetDeptId);
  };

  const resetModal = () => {
    setEditing(null);
    setTitle('');
    setBody('');
    setDepartmentId('all');
    setPriority('normal');
    setPinned(false);
    setRequireAck(true);
    setSendEmailNow(false);
    setSendSmsNow(false);
    onSetShowNewModal(false);
  };

  const openEdit = (a: Announcement) => {
    setEditing(a);
    setTitle(a.title);
    setBody(a.body);
    setDepartmentId(a.departmentId || 'all');
    setPriority(a.priority);
    setPinned(a.pinned);
    setRequireAck(a.requireAck !== false);
    setSendEmailNow(false);
    setSendSmsNow(false);
  };

  const runBroadcast = async (
    annId: string,
    payload: {
      title: string;
      body: string;
      priority: AnnouncementPriority;
      departmentId: string;
      channels: Array<'email' | 'sms'>;
    }
  ) => {
    const targets = getTargetEmployees(payload.departmentId);
    const recipients = targets
      .map((emp) => ({
        name: emp.name,
        email: employeeContacts[emp.id]?.gmail || '',
        phone: employeeContacts[emp.id]?.smsNumber || '',
      }))
      .filter(
        (r) =>
          (payload.channels.includes('email') && r.email) ||
          (payload.channels.includes('sms') && r.phone)
      );

    if (recipients.length === 0) {
      onNotify('info', 'No matching active employees have Email/SMS details for this broadcast.');
      return;
    }

    const deptLabel =
      !payload.departmentId || payload.departmentId === 'all'
        ? 'Company-wide'
        : deptMap.get(payload.departmentId) || 'Department';

    const res = await broadcastAnnouncement({
      title: payload.title,
      body: payload.body,
      priority: payload.priority,
      departmentLabel: deptLabel,
      channels: payload.channels,
      recipients,
    });

    const parts: string[] = [];
    if (payload.channels.includes('email')) {
      parts.push(
        res.emailConfigured
          ? `${res.emailSent} email${res.emailSent === 1 ? '' : 's'} sent`
          : 'SendGrid not configured'
      );
    }
    if (payload.channels.includes('sms')) {
      parts.push(
        res.smsConfigured
          ? `${res.smsSent} SMS sent`
          : 'Twilio not configured'
      );
    }
    const summary = parts.join(' · ');
    if (res.emailSent > 0 || res.smsSent > 0) {
      await recordAnnouncementBroadcast(annId, summary);
      await onRefresh();
      onNotify('success', `Announcement broadcast complete: ${summary}.`);
    } else if (res.sampleError) {
      onNotify('error', res.sampleError);
    } else {
      onNotify(
        'info',
        `Broadcast skipped (${summary}). Add keys in Reminders & Inbox → Setup Guide.`
      );
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const savedId = await saveAnnouncement(currentUid, authorName, {
        id: editing?.id,
        title,
        body,
        departmentId,
        priority,
        pinned,
        requireAck,
      });

      const channels: Array<'email' | 'sms'> = [];
      if (!editing && sendEmailNow) channels.push('email');
      if (!editing && sendSmsNow) channels.push('sms');

      const snapshot = { title: title.trim(), body: body.trim(), priority, departmentId };
      await onRefresh();
      resetModal();

      if (channels.length > 0) {
        setBroadcastingId(savedId);
        try {
          await runBroadcast(savedId, { ...snapshot, channels });
        } catch (err) {
          onNotify(
            'error',
            err instanceof Error
              ? `Published, but broadcast failed: ${err.message}`
              : 'Published, but Email/SMS broadcast failed.'
          );
        } finally {
          setBroadcastingId(null);
        }
      } else {
        onNotify('success', editing ? 'Announcement updated.' : 'Announcement published.');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save announcement.');
    } finally {
      setSaving(false);
    }
  };

  const handleAcknowledge = async (a: Announcement) => {
    setAckingId(a.id);
    try {
      await acknowledgeAnnouncement({
        announcementId: a.id,
        uid: currentUid,
        displayName: authorName,
        employeeId: currentEmployeeId,
      });
      onNotify('success', 'Read receipt recorded.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to record acknowledgment.');
    } finally {
      setAckingId(null);
    }
  };

  const handleManualBroadcast = async (a: Announcement) => {
    const channels: Array<'email' | 'sms'> = [];
    if (providerStatus.sendgridConfigured) channels.push('email');
    if (providerStatus.twilioConfigured) channels.push('sms');
    if (channels.length === 0) {
      onNotify(
        'info',
        'Configure SendGrid or Twilio in Reminders & Inbox → Setup Guide to broadcast Email/SMS.'
      );
      return;
    }
    setBroadcastingId(a.id);
    try {
      await runBroadcast(a.id, {
        title: a.title,
        body: a.body,
        priority: a.priority,
        departmentId: a.departmentId,
        channels,
      });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Broadcast failed.');
    } finally {
      setBroadcastingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteAnnouncement(id);
      await onRefresh();
      onNotify('info', 'Announcement deleted.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete announcement.');
    }
  };

  if (loading) {
    return <div className="h-56 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
        >
          <option value="all">All departments</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        {isManager && !providerStatus.sendgridConfigured && !providerStatus.twilioConfigured ? (
          <span className="text-xs text-slate-500">
            Tip: connect SendGrid or Twilio in Reminders &amp; Inbox to broadcast notices by Email/SMS.
          </span>
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">No announcements posted yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Share workflow updates, require read acknowledgments, and broadcast urgent notices via Email or SMS.
          </p>
          {isManager ? (
            <button
              type="button"
              onClick={() => onSetShowNewModal(true)}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
            >
              <Plus className="w-3.5 h-3.5" />
              Post announcement
            </button>
          ) : null}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {sorted.map((a) => {
            const pMeta = ANNOUNCEMENT_PRIORITY_META[a.priority];
            const scope =
              !a.departmentId || a.departmentId === 'all'
                ? 'Company-wide'
                : deptMap.get(a.departmentId) || 'Department';
            const acks = acksByAnn[a.id] ?? [];
            const myAck = acks.some((x) => x.uid === currentUid);
            const targetEmps = getTargetEmployees(a.departmentId);
            const totalExpected = Math.max(targetEmps.length, acks.length);
            const ackPct = totalExpected > 0 ? Math.min(100, Math.round((acks.length / totalExpected) * 100)) : 0;

            return (
              <article key={a.id} className="p-4 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      {a.pinned ? (
                        <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                          <Pin className="w-3 h-3" />
                          Pinned
                        </span>
                      ) : null}
                      {a.pinned ? <span aria-hidden="true">·</span> : null}
                      <span className={`font-medium ${pMeta.textClass}`}>{pMeta.label}</span>
                      <span aria-hidden="true">·</span>
                      <span>{scope}</span>
                      <span aria-hidden="true">·</span>
                      <span>Posted by {a.authorName}</span>
                    </div>
                    <h3 className="mt-1.5 text-base font-semibold text-slate-900">{a.title}</h3>
                    <p className="mt-2 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap max-w-3xl">
                      {a.body}
                    </p>
                  </div>
                  {isManager ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(a)}
                        title="Edit announcement"
                        className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-100"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(a.id)}
                        title="Delete announcement"
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* Read-receipt acknowledgment & Email/SMS broadcast row */}
                <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    {myAck ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Acknowledged
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={ackingId === a.id}
                        onClick={() => void handleAcknowledge(a)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {ackingId === a.id ? 'Saving...' : 'Mark as Read'}
                      </button>
                    )}

                    {(a.requireAck !== false || acks.length > 0) ? (
                      <div className="flex items-center gap-2.5 text-slate-600">
                        <span className="font-mono tabular-nums">
                          {acks.length}{totalExpected > 0 ? ` / ${totalExpected}` : ''} read
                        </span>
                        {totalExpected > 0 ? (
                          <div className="w-20 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                              style={{ width: `${ackPct}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {a.broadcastSummary ? (
                      <span className="inline-flex items-center gap-1 text-slate-500">
                        <Mail className="w-3 h-3" />
                        {a.broadcastSummary}
                      </span>
                    ) : null}
                  </div>

                  {isManager ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setReceiptsTarget(a)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Users className="w-3.5 h-3.5" />
                        Receipts
                      </button>
                      <button
                        type="button"
                        disabled={broadcastingId === a.id}
                        onClick={() => void handleManualBroadcast(a)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {broadcastingId === a.id ? 'Broadcasting...' : 'Broadcast Email/SMS'}
                      </button>
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Post / Edit Announcement Modal */}
      {showNewModal || editing ? (
        <Modal
          title={editing ? 'Edit Announcement' : 'Post Announcement'}
          onClose={resetModal}
        >
          <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Updated Friday deadline cutoffs"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Message</label>
              <textarea
                rows={5}
                required
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write the notice for your team..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Audience</label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">Company-wide</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as AnnouncementPriority)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="normal">General</option>
                  <option value="important">Important</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-200">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={pinned}
                  onChange={(e) => setPinned(e.target.checked)}
                />
                Pin this notice to the Dashboard
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={requireAck}
                  onChange={(e) => setRequireAck(e.target.checked)}
                />
                Track read-receipt acknowledgments from the team
              </label>

              {!editing ? (
                <div className="pt-2 space-y-1.5">
                  <div className="text-xs font-medium text-slate-600">
                    Optional Email &amp; SMS broadcast ({getTargetEmployees(departmentId).length} active members)
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={sendEmailNow}
                        onChange={(e) => setSendEmailNow(e.target.checked)}
                        disabled={!providerStatus.sendgridConfigured}
                      />
                      Send Email via SendGrid
                      {!providerStatus.sendgridConfigured ? (
                        <span className="text-slate-400">(not configured)</span>
                      ) : null}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={sendSmsNow}
                        onChange={(e) => setSendSmsNow(e.target.checked)}
                        disabled={!providerStatus.twilioConfigured}
                      />
                      Send SMS via Twilio
                      {!providerStatus.twilioConfigured ? (
                        <span className="text-slate-400">(not configured)</span>
                      ) : null}
                    </label>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={resetModal}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {saving
                  ? 'Saving...'
                  : editing
                    ? 'Save Changes'
                    : sendEmailNow || sendSmsNow
                      ? 'Publish & Broadcast'
                      : 'Publish'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* Read Receipts Modal (managers only) */}
      {receiptsTarget ? (
        <Modal
          title="Read Receipts"
          subtitle={receiptsTarget.title}
          onClose={() => setReceiptsTarget(null)}
        >
          {(() => {
            const acks = acksByAnn[receiptsTarget.id] ?? [];
            const ackedEmpIds = new Set(acks.map((x) => x.employeeId).filter(Boolean));
            const ackedUids = new Set(acks.map((x) => x.uid));
            const targetEmps = getTargetEmployees(receiptsTarget.departmentId);
            const pending = targetEmps.filter(
              (emp) => !ackedEmpIds.has(emp.id) && (!emp.linkedUid || !ackedUids.has(emp.linkedUid))
            );

            return (
              <div className="space-y-5 text-xs">
                <div>
                  <div className="font-semibold text-emerald-700 mb-2">
                    Acknowledged ({acks.length})
                  </div>
                  {acks.length === 0 ? (
                    <p className="text-slate-500">No one has acknowledged this notice yet.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {acks.map((ack) => (
                        <li key={ack.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ack.displayName}</span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {ack.acknowledgedAt?.toDate
                              ? formatDateTime(ack.acknowledgedAt.toDate().toISOString())
                              : 'Just now'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <div className="font-semibold text-slate-700 mb-2">
                    Still Pending ({pending.length})
                  </div>
                  {pending.length === 0 ? (
                    <p className="text-emerald-700">Everyone in this audience has read this notice.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {pending.map((emp) => (
                        <li key={emp.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                          <span className="text-slate-800">{emp.name}</span>
                          <span className="text-slate-400">
                            {deptMap.get(emp.departmentId) || 'General'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            );
          })()}
        </Modal>
      ) : null}
    </div>
  );
}
