import { useMemo, useState } from 'react';
import { BellRing, ChevronDown, ChevronUp, Copy, ExternalLink, Mail, MessageSquare, Play, RefreshCw, Save, Send, Settings2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SubmitWorkModal } from './SubmitWorkModal';
import { SendEmailModal } from './SendEmailModal';
import {
  confirmTicketStarted,
  confirmTicketSubmittedForReview,
  resendTicketReminders,
  saveReminderRules,
} from '../lib/dataService';
import {
  autoDispatchIfConfigured,
  dispatchLiveReminder,
  sendTestDispatch,
  summarizeDispatchResult,
  type ProviderStatus,
} from '../lib/dispatchService';
import { buildSmsHref, type EmailDraftPayload } from '../lib/gmailService';
import {
  buildConfirmUrl,
  computeTicketNudgeReason,
  formatDateTime,
  formatShortDate,
  REMINDER_STATUS_META,
  TICKET_STATUS_META,
} from '../lib/format';
import type { Employee, PrivateContact, Reminder, ReminderRules, Ticket } from '../types';

interface RemindersViewProps {
  reminders: Reminder[];
  tickets: Ticket[];
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  reminderRules: ReminderRules;
  onUpdateReminderRules: (rules: ReminderRules) => void;
  providerStatus: ProviderStatus;
  onRefreshProviderStatus: () => Promise<void>;
  currentUid: string;
  actorName: string;
  isManager: boolean;
  nowMs: number;
  loading: boolean;
  onOpenTicket: (ticket: Ticket) => void;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function RemindersView({
  reminders,
  tickets,
  employees,
  employeeContacts,
  reminderRules,
  onUpdateReminderRules,
  providerStatus,
  onRefreshProviderStatus,
  currentUid,
  actorName,
  isManager,
  nowMs,
  loading,
  onOpenTicket,
  onNotify,
}: RemindersViewProps) {
  const { gmailConnected, connectGmail } = useAuth();
  const [subTab, setSubTab] = useState<'inbox' | 'nudge' | 'tracker'>('inbox');
  const [channelFilter, setChannelFilter] = useState<'all' | 'email' | 'sms'>('all');
  const [selectedReminderId, setSelectedReminderId] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [submitTarget, setSubmitTarget] = useState<{ ticket: Ticket; reminder: Reminder } | null>(null);
  const [emailDraft, setEmailDraft] = useState<EmailDraftPayload | null>(null);

  // Rules editor state
  const [unconfirmedHours, setUnconfirmedHours] = useState(reminderRules.unconfirmedAfterHours);
  const [dueSoonHours, setDueSoonHours] = useState(reminderRules.dueSoonBeforeHours);
  const [savingRules, setSavingRules] = useState(false);

  // Setup guide & test sender state
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [testPhone, setTestPhone] = useState('');
  const [sendingTest, setSendingTest] = useState<'email' | 'sms' | null>(null);
  const [testResult, setTestResult] = useState<{
    channel: 'email' | 'sms';
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const filtered = useMemo(() => {
    return reminders.filter((r) => channelFilter === 'all' || r.channel === channelFilter);
  }, [reminders, channelFilter]);

  const selectedReminder = useMemo(() => {
    return filtered.find((r) => r.id === selectedReminderId) ?? filtered[0] ?? null;
  }, [filtered, selectedReminderId]);

  const ticketMap = useMemo(() => new Map(tickets.map((t) => [t.id, t])), [tickets]);

  const nudgeQueue = useMemo(() => {
    return tickets
      .map((ticket) => {
        const reason = computeTicketNudgeReason(ticket, reminderRules, nowMs);
        return reason ? { ticket, reason } : null;
      })
      .filter((x): x is { ticket: Ticket; reason: NonNullable<ReturnType<typeof computeTicketNudgeReason>> } => Boolean(x))
      .sort((a, b) => b.reason.severity - a.reason.severity);
  }, [tickets, reminderRules, nowMs]);

  const handleConfirmStart = async (rem: Reminder) => {
    const ticket = ticketMap.get(rem.ticketId);
    if (!ticket) {
      onNotify('error', 'Linked ticket not found in current view.');
      return;
    }
    setBusyId(rem.id);
    try {
      const siblingReminders = reminders.filter((r) => r.ticketId === ticket.id);
      await confirmTicketStarted(ticket, siblingReminders, currentUid, actorName);
      onNotify('success', `Confirmed start on ${ticket.code}. Live tracking is now running.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to confirm start.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDoneSubmit = async (proofUrl: string, completionNote: string) => {
    if (!submitTarget) return;
    const { ticket, reminder } = submitTarget;
    setBusyId(reminder.id);
    try {
      const siblingReminders = reminders.filter((r) => r.ticketId === ticket.id);
      const res = await confirmTicketSubmittedForReview({
        actorUid: currentUid,
        actorName,
        isManager,
        ticket,
        ticketReminders: siblingReminders,
        employees,
        employeeContacts,
        proofUrl,
        completionNote,
      });
      setSubmitTarget(null);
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
          `Submitted ${ticket.code} for review & auto-assigned Phase ${res.advancedToLabel}.${suffix}`
        );
      } else if (res.goalCompleted) {
        onNotify('success', `Submitted ${ticket.code}. All phases of the goal are complete.`);
      } else {
        onNotify('success', `Work confirmed done on ${ticket.code} and opened for review.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit work for review.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const saved = await saveReminderRules(currentUid, {
        unconfirmedAfterHours: unconfirmedHours,
        dueSoonBeforeHours: dueSoonHours,
      });
      onUpdateReminderRules(saved);
      onNotify('success', 'Follow-up nudge rules updated.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save nudge rules.');
    } finally {
      setSavingRules(false);
    }
  };

  const handleSendNudge = async (ticket: Ticket, reasonLabel: string) => {
    const emp = employees.find((e) => e.id === ticket.assigneeId);
    if (!emp) {
      onNotify('error', `Assign an employee to ${ticket.code} before nudging.`);
      return;
    }
    setBusyId(ticket.id);
    try {
      const contact = employeeContacts[emp.id];
      await resendTicketReminders(
        currentUid,
        actorName,
        ticket,
        emp,
        contact?.gmail || '',
        contact?.smsNumber || '',
        { isNudge: true, nudgeReason: reasonLabel }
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
          recipientName: emp.name,
          recipientEmail: contact?.gmail || '',
          recipientPhone: contact?.smsNumber || '',
          confirmToken: ticket.confirmToken,
          isNudge: true,
          nudgeReason: reasonLabel,
        },
        actorUid: currentUid,
        actorName,
      });
      if (disp) {
        onNotify(disp.tone, disp.text);
      } else {
        onNotify('info', `Follow-up queued for ${emp.name}. Confirm below to send via Gmail.`);
      }
      if (!providerStatus.sendgridConfigured && contact?.gmail) {
        setEmailDraft({
          ticketId: ticket.id,
          ticketCode: ticket.code,
          ticketTitle: ticket.title,
          phaseLabel: ticket.phaseLabel,
          instructions: ticket.instructions,
          deadline: ticket.deadline,
          recipientName: emp.name,
          recipientEmail: contact.gmail,
          confirmToken: ticket.confirmToken,
          isNudge: true,
          nudgeReason: reasonLabel,
        });
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to send nudge.');
    } finally {
      setBusyId(null);
    }
  };

  const handleNudgeAll = async () => {
    const eligible = nudgeQueue.filter((item) => employees.some((e) => e.id === item.ticket.assigneeId));
    if (eligible.length === 0) {
      onNotify('info', 'No assigned tickets currently need nudging.');
      return;
    }
    setBusyId('nudge_all');
    try {
      let liveSent = 0;
      await Promise.all(
        eligible.map(async ({ ticket, reason }) => {
          const emp = employees.find((e) => e.id === ticket.assigneeId)!;
          const contact = employeeContacts[emp.id];
          await resendTicketReminders(
            currentUid,
            actorName,
            ticket,
            emp,
            contact?.gmail || '',
            contact?.smsNumber || '',
            { isNudge: true, nudgeReason: reason.label }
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
              recipientName: emp.name,
              recipientEmail: contact?.gmail || '',
              recipientPhone: contact?.smsNumber || '',
              confirmToken: ticket.confirmToken,
              isNudge: true,
              nudgeReason: reason.label,
            },
            actorUid: currentUid,
            actorName,
          });
          if (disp?.dispatched) liveSent += 1;
        })
      );
      onNotify(
        'success',
        liveSent > 0
          ? `Dispatched ${liveSent} live follow-up nudge${liveSent === 1 ? '' : 's'} and updated the inbox.`
          : `Queued ${eligible.length} follow-up nudge${eligible.length === 1 ? '' : 's'} in Reminders & Inbox.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to send batch nudges.');
    } finally {
      setBusyId(null);
    }
  };

  const copyLink = async (token: string) => {
    const url = buildConfirmUrl(token);
    try {
      await navigator.clipboard.writeText(url);
      onNotify('info', 'Confirmation link copied.');
    } catch {
      onNotify('info', url);
    }
  };

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-5">
      {/* Live provider readiness strip + collapsible Setup Guide & Test Sender (managers only) */}
      {isManager ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <Mail className="w-3.5 h-3.5 text-slate-500" />
                <span className="font-medium text-slate-800">SendGrid Email:</span>
                <span className={providerStatus.sendgridConfigured ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                  {providerStatus.sendgridConfigured
                    ? `Connected (${providerStatus.sendgridFromMasked})`
                    : 'Not configured'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                <span className="font-medium text-slate-800">Twilio SMS:</span>
                <span className={providerStatus.twilioConfigured ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                  {providerStatus.twilioConfigured
                    ? `Connected (${providerStatus.twilioFromMasked})`
                    : 'Not configured'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-4 shrink-0">
              <button
                type="button"
                onClick={() => setShowSetupGuide((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
              >
                <Settings2 className="w-3.5 h-3.5" />
                Setup Guide &amp; Test Send
                {showSetupGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => void onRefreshProviderStatus()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
            </div>
          </div>

          {showSetupGuide ? (
            <div className="px-5 py-5 border-t border-slate-200 bg-slate-50/50 grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* SendGrid Email Setup + Test */}
              <div className="space-y-3">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-slate-500" />
                    SendGrid Email Setup
                  </h3>
                  <ol className="mt-1.5 space-y-1 text-xs text-slate-600 list-decimal list-inside">
                    <li>Open <span className="font-medium text-slate-800">Settings → Secrets</span> in the workspace.</li>
                    <li>Add <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">SENDGRID_API_KEY</code> and a verified <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">SENDGRID_FROM_EMAIL</code>.</li>
                    <li>Optional: add <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">SENDGRID_FROM_NAME</code> and <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">SENDGRID_REPLY_TO</code>.</li>
                  </ol>
                  <p className="mt-2 text-[11px] text-slate-500 leading-relaxed">
                    <span className="font-medium text-slate-700">Inbox placement tip:</span> Click and open tracking are already disabled. For best delivery out of Spam, authenticate your own domain (SPF, DKIM, DMARC) in SendGrid instead of sending from a free <code className="font-mono">@gmail.com</code> address.
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!testEmail.trim()) return;
                    setSendingTest('email');
                    setTestResult(null);
                    try {
                      const res = await sendTestDispatch('email', testEmail.trim());
                      if (res.status === 'sent') {
                        setTestResult({ channel: 'email', tone: 'success', text: `Test email sent to ${testEmail.trim()}.` });
                        onNotify('success', `Test email sent via SendGrid to ${testEmail.trim()}.`);
                      } else {
                        setTestResult({ channel: 'email', tone: 'error', text: res.message || 'SendGrid is not configured or rejected the test.' });
                      }
                    } catch (err) {
                      setTestResult({ channel: 'email', tone: 'error', text: err instanceof Error ? err.message : 'Test email failed.' });
                    } finally {
                      setSendingTest(null);
                    }
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="email"
                    required
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="flex-1 min-w-0 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:border-[#1D4ED8] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sendingTest === 'email'}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingTest === 'email' ? 'Sending...' : 'Send Test Email'}
                  </button>
                </form>
                {testResult?.channel === 'email' ? (
                  <p className={`text-xs ${testResult.tone === 'success' ? 'text-emerald-700' : 'text-red-700'}`}>
                    {testResult.text}
                  </p>
                ) : null}
              </div>

              {/* Twilio SMS Setup + Test */}
              <div className="space-y-3">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                    Twilio SMS Setup
                  </h3>
                  <ol className="mt-1.5 space-y-1 text-xs text-slate-600 list-decimal list-inside">
                    <li>Open <span className="font-medium text-slate-800">Settings → Secrets</span> in the workspace.</li>
                    <li>Add <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">TWILIO_ACCOUNT_SID</code> and <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">TWILIO_AUTH_TOKEN</code>.</li>
                    <li>Add <code className="font-mono text-[11px] px-1 py-0.5 bg-white border border-slate-200 rounded">TWILIO_FROM_NUMBER</code> in E.164 format (e.g. +15551234567).</li>
                  </ol>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!testPhone.trim()) return;
                    setSendingTest('sms');
                    setTestResult(null);
                    try {
                      const res = await sendTestDispatch('sms', testPhone.trim());
                      if (res.status === 'sent') {
                        setTestResult({ channel: 'sms', tone: 'success', text: `Test SMS sent to ${testPhone.trim()}.` });
                        onNotify('success', `Test SMS sent via Twilio to ${testPhone.trim()}.`);
                      } else {
                        setTestResult({ channel: 'sms', tone: 'error', text: res.message || 'Twilio is not configured or rejected the test.' });
                      }
                    } catch (err) {
                      setTestResult({ channel: 'sms', tone: 'error', text: err instanceof Error ? err.message : 'Test SMS failed.' });
                    } finally {
                      setSendingTest(null);
                    }
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="tel"
                    required
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="+15551234567"
                    className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:border-[#1D4ED8] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sendingTest === 'sms'}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingTest === 'sms' ? 'Sending...' : 'Send Test SMS'}
                  </button>
                </form>
                {testResult?.channel === 'sms' ? (
                  <p className={`text-xs ${testResult.tone === 'success' ? 'text-emerald-700' : 'text-red-700'}`}>
                    {testResult.text}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Sub-navigation + channel filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setSubTab('inbox')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'inbox' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Email &amp; SMS Inbox
          </button>
          <button
            type="button"
            onClick={() => setSubTab('nudge')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'nudge' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Nudge Queue{nudgeQueue.length > 0 ? ` (${nudgeQueue.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('tracker')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'tracker' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Tracking Log
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isManager ? (
            <button
              type="button"
              disabled={connectingGmail}
              onClick={async () => {
                if (gmailConnected) {
                  onNotify('info', 'Gmail is connected for this session and ready to send emails.');
                  return;
                }
                setConnectingGmail(true);
                try {
                  const tok = await connectGmail();
                  if (tok) onNotify('success', 'Gmail connected. You can now send real emails.');
                } catch (err) {
                  onNotify('error', err instanceof Error ? err.message : 'Gmail connection cancelled.');
                } finally {
                  setConnectingGmail(false);
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap ${
                gmailConnected
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              {connectingGmail ? 'Connecting...' : gmailConnected ? 'Gmail Ready' : 'Connect Gmail'}
            </button>
          ) : null}

          {subTab !== 'nudge' ? (
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
              {(['all', 'email', 'sms'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setChannelFilter(c)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    channelFilter === c ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {c === 'all' ? 'All Channels' : c === 'email' ? 'Gmail' : 'SMS'}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {subTab === 'nudge' ? (
        <div className="space-y-5">
          {/* Configurable rules bar */}
          {isManager ? (
            <form
              onSubmit={(e) => void handleSaveRules(e)}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1 max-w-xl">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Flag unconfirmed receipt after (hours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={unconfirmedHours}
                    onChange={(e) => setUnconfirmedHours(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Flag approaching deadline before (hours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={dueSoonHours}
                    onChange={(e) => setDueSoonHours(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="submit"
                  disabled={savingRules}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingRules ? 'Saving...' : 'Save Rules'}
                </button>
                <button
                  type="button"
                  disabled={nudgeQueue.length === 0 || busyId === 'nudge_all'}
                  onClick={() => void handleNudgeAll()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  {busyId === 'nudge_all' ? 'Sending...' : `Nudge All (${nudgeQueue.length})`}
                </button>
              </div>
            </form>
          ) : null}

          {/* Flagged tickets table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {nudgeQueue.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-slate-800">All active tickets are on track</p>
                <p className="text-xs text-slate-500 mt-1">
                  No unconfirmed tasks exceed {reminderRules.unconfirmedAfterHours}h and no deadlines are within {reminderRules.dueSoonBeforeHours}h.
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
                      <th className="py-2.5 px-4 whitespace-nowrap">Alert Reason</th>
                      <th className="py-2.5 px-6 text-right whitespace-nowrap">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {nudgeQueue.map(({ ticket, reason }) => {
                      const sMeta = TICKET_STATUS_META[ticket.status];
                      const reasonClass =
                        reason.type === 'overdue'
                          ? 'text-red-700 font-medium'
                          : reason.type === 'due_soon'
                            ? 'text-amber-700 font-medium'
                            : 'text-slate-700 font-medium';
                      return (
                        <tr key={ticket.id} className="hover:bg-slate-50/70 transition-colors">
                          <td
                            onClick={() => onOpenTicket(ticket)}
                            className="py-3 px-6 cursor-pointer min-w-[220px]"
                          >
                            <div className="font-medium text-slate-900 truncate max-w-xs">{ticket.title}</div>
                            <div className="text-xs text-slate-500 font-mono tabular-nums">
                              {ticket.code} · Due {formatShortDate(ticket.deadline)}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{ticket.assigneeName}</td>
                          <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${sMeta.textClass}`}>
                            {sMeta.label}
                          </td>
                          <td className={`py-3 px-4 text-xs whitespace-nowrap font-mono tabular-nums ${reasonClass}`}>
                            {reason.label}
                          </td>
                          <td className="py-3 px-6 text-right whitespace-nowrap">
                            {isManager ? (
                              <button
                                type="button"
                                disabled={busyId === ticket.id}
                                onClick={() => void handleSendNudge(ticket, reason.label)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 rounded-md transition-colors disabled:opacity-50"
                              >
                                <BellRing className="w-3.5 h-3.5" />
                                {busyId === ticket.id ? 'Sending...' : 'Send Nudge'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onOpenTicket(ticket)}
                                className="text-xs font-medium text-[#1D4ED8]"
                              >
                                View
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">No reminders dispatched yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Assign a ticket or launch a phased goal to generate Email and SMS reminders with confirmation buttons.
          </p>
        </div>
      ) : subTab === 'inbox' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Message list */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
            {filtered.map((rem) => {
              const active = selectedReminder?.id === rem.id;
              const statusMeta = REMINDER_STATUS_META[rem.deliveryStatus];
              return (
                <button
                  key={rem.id}
                  type="button"
                  onClick={() => setSelectedReminderId(rem.id)}
                  className={`w-full text-left px-5 py-4 transition-colors ${
                    active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                      {rem.channel === 'email' ? (
                        <Mail className="w-3.5 h-3.5 text-slate-500" />
                      ) : (
                        <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      {rem.channel === 'email' ? 'Gmail' : 'SMS'} · {rem.recipientName}
                    </span>
                    <span className="font-mono tabular-nums">{rem.ticketCode}</span>
                  </div>
                  <div className="mt-1.5 text-sm font-medium text-slate-900 truncate">
                    {rem.channel === 'email' ? rem.subject : rem.ticketTitle}
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs">
                    <span className={`font-medium ${statusMeta.textClass}`}>{statusMeta.label}</span>
                    <span className="text-slate-400 font-mono tabular-nums">
                      Due {formatShortDate(rem.deadline)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Preview pane with the 2 live confirmation buttons */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
            {selectedReminder ? (
              (() => {
                const ticket = ticketMap.get(selectedReminder.ticketId);
                const statusMeta = REMINDER_STATUS_META[selectedReminder.deliveryStatus];
                const isBusy = busyId === selectedReminder.id;
                const canStart = selectedReminder.deliveryStatus === 'sent' && ticket?.status === 'not_started';
                const canDone =
                  ticket?.status === 'working' ||
                  (isManager && ticket?.status === 'not_started');

                return (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                      <div>
                        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-slate-800">
                            {selectedReminder.channel === 'email' ? 'Simulated Gmail Message' : 'Simulated SMS Thread'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={statusMeta.textClass}>{statusMeta.label}</span>
                        </div>
                        <h3 className="mt-1 text-base font-semibold text-slate-900">
                          {selectedReminder.channel === 'email'
                            ? selectedReminder.subject
                            : `${selectedReminder.ticketCode} — ${selectedReminder.ticketTitle}`}
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isManager && selectedReminder.channel === 'email' && providerStatus.sendgridConfigured ? (
                          <button
                            type="button"
                            disabled={busyId === `sg_${selectedReminder.id}`}
                            onClick={async () => {
                              setBusyId(`sg_${selectedReminder.id}`);
                              try {
                                const res = await dispatchLiveReminder({
                                  request: {
                                    ticketId: selectedReminder.ticketId,
                                    ticketCode: selectedReminder.ticketCode,
                                    ticketTitle: selectedReminder.ticketTitle,
                                    phaseLabel: selectedReminder.phaseLabel,
                                    instructions: selectedReminder.instructions,
                                    deadline: selectedReminder.deadline,
                                    recipientName: selectedReminder.recipientName,
                                    recipientEmail: selectedReminder.recipientTarget,
                                    confirmToken: selectedReminder.confirmToken,
                                    channels: ['email'],
                                    subject: selectedReminder.subject,
                                    emailBody: selectedReminder.messageBody,
                                  },
                                  actorUid: currentUid,
                                  actorName,
                                });
                                const summary = summarizeDispatchResult(res, selectedReminder.recipientName);
                                onNotify(summary.tone, summary.text);
                              } catch (err) {
                                onNotify('error', err instanceof Error ? err.message : 'Unable to send via SendGrid.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap disabled:opacity-60"
                          >
                            <Send className="w-3.5 h-3.5" />
                            {busyId === `sg_${selectedReminder.id}` ? 'Sending...' : 'Send via SendGrid'}
                          </button>
                        ) : null}
                        {isManager && selectedReminder.channel === 'email' ? (
                          <button
                            type="button"
                            onClick={() =>
                              setEmailDraft({
                                ticketId: selectedReminder.ticketId,
                                ticketCode: selectedReminder.ticketCode,
                                ticketTitle: selectedReminder.ticketTitle,
                                phaseLabel: selectedReminder.phaseLabel,
                                instructions: selectedReminder.instructions,
                                deadline: selectedReminder.deadline,
                                recipientName: selectedReminder.recipientName,
                                recipientEmail: selectedReminder.recipientTarget,
                                confirmToken: selectedReminder.confirmToken,
                                subject: selectedReminder.subject,
                                bodyText: selectedReminder.messageBody,
                              })
                            }
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap ${
                              providerStatus.sendgridConfigured
                                ? 'text-slate-700 bg-white border border-slate-300 hover:bg-slate-50'
                                : 'text-white bg-[#1D4ED8] hover:bg-[#1E40AF]'
                            }`}
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Send via Gmail
                          </button>
                        ) : null}
                        {isManager && selectedReminder.channel === 'sms' && providerStatus.twilioConfigured ? (
                          <button
                            type="button"
                            disabled={busyId === `tw_${selectedReminder.id}`}
                            onClick={async () => {
                              setBusyId(`tw_${selectedReminder.id}`);
                              try {
                                const res = await dispatchLiveReminder({
                                  request: {
                                    ticketId: selectedReminder.ticketId,
                                    ticketCode: selectedReminder.ticketCode,
                                    ticketTitle: selectedReminder.ticketTitle,
                                    phaseLabel: selectedReminder.phaseLabel,
                                    deadline: selectedReminder.deadline,
                                    recipientName: selectedReminder.recipientName,
                                    recipientPhone: selectedReminder.recipientTarget,
                                    confirmToken: selectedReminder.confirmToken,
                                    channels: ['sms'],
                                    smsBody: selectedReminder.messageBody,
                                  },
                                  actorUid: currentUid,
                                  actorName,
                                });
                                const summary = summarizeDispatchResult(res, selectedReminder.recipientName);
                                onNotify(summary.tone, summary.text);
                              } catch (err) {
                                onNotify('error', err instanceof Error ? err.message : 'Unable to send via Twilio.');
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap disabled:opacity-60"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            {busyId === `tw_${selectedReminder.id}` ? 'Sending...' : 'Send via Twilio'}
                          </button>
                        ) : null}
                        {isManager && selectedReminder.channel === 'sms' ? (
                          <a
                            href={buildSmsHref(selectedReminder.recipientTarget, selectedReminder.messageBody)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            Open SMS App
                          </a>
                        ) : null}
                        {ticket ? (
                          <button
                            type="button"
                            onClick={() => onOpenTicket(ticket)}
                            className="text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                          >
                            Open ticket
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="py-3 border-b border-slate-100 text-xs text-slate-600 space-y-1">
                      <div>
                        <span className="text-slate-400">To: </span>
                        <span className="font-medium text-slate-900">{selectedReminder.recipientName}</span>{' '}
                        <span className="font-mono text-slate-500">({selectedReminder.recipientTarget})</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Deadline: </span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatShortDate(selectedReminder.deadline)}
                        </span>
                        {selectedReminder.phaseLabel ? (
                          <span className="ml-2 text-slate-500">· Phase {selectedReminder.phaseLabel}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="my-5">
                      {selectedReminder.channel === 'sms' ? (
                        <div className="max-w-md bg-slate-100 border border-slate-200 rounded-2xl rounded-tl-sm px-4 py-3 text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                          {selectedReminder.messageBody}
                        </div>
                      ) : (
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                          {selectedReminder.messageBody}
                        </div>
                      )}
                    </div>

                    <div className="pt-4 border-t border-slate-200 space-y-3">
                      <div className="text-xs font-medium text-slate-700">
                        Interactive Reminder Buttons (updates dashboard in real time)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          disabled={!canStart || isBusy}
                          onClick={() => void handleConfirmStart(selectedReminder)}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border transition-colors bg-[#1D4ED8] text-white border-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed"
                        >
                          <Play className="w-3.5 h-3.5 shrink-0" />
                          Confirm Received &amp; Start Work
                        </button>
                        <button
                          type="button"
                          disabled={!canDone || isBusy || !ticket}
                          onClick={() =>
                            ticket && setSubmitTarget({ ticket, reminder: selectedReminder })
                          }
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border transition-colors bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed"
                        >
                          <Send className="w-3.5 h-3.5 shrink-0" />
                          Confirm Work Done &amp; Review
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-slate-500">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => void copyLink(selectedReminder.confirmToken)}
                            className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Copy shareable link
                          </button>
                          <a
                            href={buildConfirmUrl(selectedReminder.confirmToken)}
                            className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Open standalone link
                          </a>
                        </div>
                        {selectedReminder.startedAt ? (
                          <span className="font-mono tabular-nums">
                            Started {formatDateTime(selectedReminder.startedAt)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : null}
          </div>
        </div>
      ) : (
        /* Reminder Tracking Log Table */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6 whitespace-nowrap">Recipient</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Channel</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Ticket</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Started</th>
                  <th className="py-2.5 px-6 whitespace-nowrap">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((rem) => {
                  const statusMeta = REMINDER_STATUS_META[rem.deliveryStatus];
                  const ticket = ticketMap.get(rem.ticketId);
                  return (
                    <tr
                      key={rem.id}
                      onClick={() => ticket && onOpenTicket(ticket)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-6">
                        <div className="font-medium text-slate-900">{rem.recipientName}</div>
                        <div className="text-xs font-mono text-slate-500">{rem.recipientTarget}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {rem.channel === 'email' ? 'Gmail' : 'SMS'}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-mono text-slate-700">{rem.ticketCode}</div>
                        <div className="text-slate-500 truncate max-w-[200px]">{rem.ticketTitle}</div>
                      </td>
                      <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${statusMeta.textClass}`}>
                        {statusMeta.label}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTime(rem.startedAt)}
                      </td>
                      <td className="py-3 px-6 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTime(rem.submittedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {submitTarget ? (
        <SubmitWorkModal
          ticketCode={submitTarget.ticket.code}
          ticketTitle={submitTarget.ticket.title}
          initialProofUrl={submitTarget.ticket.proofUrl}
          initialCompletionNote={submitTarget.ticket.completionNote}
          busy={busyId === submitTarget.reminder.id}
          onCancel={() => setSubmitTarget(null)}
          onSubmit={handleConfirmDoneSubmit}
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
          }}
        />
      ) : null}
    </div>
  );
}
