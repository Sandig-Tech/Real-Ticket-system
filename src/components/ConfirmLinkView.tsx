import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock, ExternalLink, Play, Send } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SubmitWorkModal } from './SubmitWorkModal';
import {
  confirmTicketStarted,
  confirmTicketSubmittedForReview,
  lookupTicketByConfirmToken,
} from '../lib/dataService';
import {
  computeLiveElapsedSeconds,
  formatDateTime,
  formatDuration,
  formatShortDate,
  TICKET_STATUS_META,
} from '../lib/format';
import type { Employee, PrivateContact, Reminder, Ticket } from '../types';

interface ConfirmLinkViewProps {
  token: string;
  initialAction?: 'start' | 'done' | '';
  employees: Employee[];
  employeeContacts: Record<string, PrivateContact>;
  onBackToWorkspace: () => void;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function ConfirmLinkView({
  token,
  initialAction = '',
  employees,
  employeeContacts,
  onBackToWorkspace,
  onNotify,
}: ConfirmLinkViewProps) {
  const { user, profile, isManager, logOut } = useAuth();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const autoActionHandledRef = useRef(false);

  const actorName = profile?.displayName || user?.displayName || 'Team Member';
  const viewerUid = user?.uid || '';
  const viewerEmployeeId = profile?.employeeId || '';

  const load = async () => {
    if (!viewerUid) return;
    setLoading(true);
    setError(null);
    try {
      const res = await lookupTicketByConfirmToken(token, {
        isManager,
        uid: viewerUid,
        employeeId: viewerEmployeeId,
      });
      if (!res.ticket) {
        setError(
          `This confirmation link could not be found for ${user?.email || 'your signed-in account'}. Make sure you signed in with the same email address that received this ticket.`
        );
      }
      setTicket(res.ticket);
      setReminders(res.reminders);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/permission|insufficient/i.test(msg)) {
        setError(
          `You are signed in as ${user?.email || 'a different account'}, which does not match this ticket's assignee. Switch to the invited Google account or ask your manager to verify your email in Team & Roles.`
        );
      } else {
        setError(msg || 'Unable to load confirmation ticket.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, viewerUid, viewerEmployeeId, isManager]);

  useEffect(() => {
    if (ticket?.status !== 'working') return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ticket?.status]);

  // One-click email deep-link handling (?confirm=<token>&action=start|done)
  useEffect(() => {
    if (!initialAction || !ticket || !user || loading || autoActionHandledRef.current) return;
    autoActionHandledRef.current = true;

    const cleanActionFromUrl = () => {
      const url = new URL(window.location.href);
      url.searchParams.delete('action');
      window.history.replaceState({}, '', url.pathname + url.search);
    };

    if (initialAction === 'start' && ticket.status === 'not_started') {
      cleanActionFromUrl();
      void handleStart();
    } else if (
      initialAction === 'done' &&
      (ticket.status === 'working' || ticket.status === 'not_started')
    ) {
      cleanActionFromUrl();
      setShowSubmitModal(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialAction, ticket, user, loading]);

  const handleStart = async () => {
    if (!ticket || !user) return;
    setBusy(true);
    try {
      await confirmTicketStarted(ticket, reminders, user.uid, actorName);
      onNotify('success', 'Work confirmed and live tracking has started.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to start work tracking.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (proofUrl: string, completionNote: string) => {
    if (!ticket || !user) return;
    setBusy(true);
    try {
      const res = await confirmTicketSubmittedForReview({
        actorUid: user.uid,
        actorName,
        isManager,
        ticket,
        ticketReminders: reminders,
        employees,
        employeeContacts,
        proofUrl,
        completionNote,
      });
      setShowSubmitModal(false);
      if (res.advancedToLabel) {
        onNotify('success', `Submitted for review and auto-assigned Phase ${res.advancedToLabel}.`);
      } else if (res.goalCompleted) {
        onNotify('success', 'Submitted for review. All goal phases are complete.');
      } else {
        onNotify('success', 'Work marked done and opened for manager review.');
      }
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to submit for review.');
    } finally {
      setBusy(false);
    }
  };

  const canStart = ticket?.status === 'not_started';
  const canSubmit = ticket?.status === 'working' || ticket?.status === 'not_started';
  const statusMeta = ticket ? TICKET_STATUS_META[ticket.status] : null;
  const elapsed = ticket
    ? computeLiveElapsedSeconds(ticket.elapsedSeconds, ticket.trackingStartedAt, ticket.status, nowMs)
    : 0;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-start sm:items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-xl py-2 sm:py-0">
        <div className="flex items-center justify-between mb-4 sm:mb-5">
          <div className="font-[Plus_Jakarta_Sans] text-lg font-bold text-slate-900">TaskFlow</div>
          <button
            type="button"
            onClick={onBackToWorkspace}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap py-1.5 px-2 -mr-2 rounded-lg active:bg-slate-200/60"
          >
            <ArrowLeft className="w-4 h-4" />
            Open workspace
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-7 md:p-8">
          {loading ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-4 w-28 bg-slate-200 rounded" />
              <div className="h-6 w-3/4 bg-slate-200 rounded" />
              <div className="h-20 w-full bg-slate-100 rounded" />
              <div className="h-11 w-full bg-slate-200 rounded" />
            </div>
          ) : error || !ticket ? (
            <div className="text-center py-6">
              <h1 className="text-lg font-semibold text-slate-900">Confirmation link unavailable</h1>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                {error || 'This task link is invalid or restricted.'}
              </p>
              <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void load()}
                  className="px-4 py-2.5 text-sm font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
                >
                  Retry access
                </button>
                <button
                  type="button"
                  onClick={() => void logOut()}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Switch Google account
                </button>
                <button
                  type="button"
                  onClick={onBackToWorkspace}
                  className="px-4 py-2.5 text-sm font-medium text-slate-600 hover:text-slate-900"
                >
                  Open dashboard
                </button>
              </div>
            </div>
          ) : (
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-mono font-medium text-slate-700 tabular-nums">{ticket.code}</span>
                {ticket.phaseLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">Phase {ticket.phaseLabel}</span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span className={`font-medium ${statusMeta?.textClass}`}>{statusMeta?.label}</span>
              </div>

              <h1 className="mt-2 text-xl font-semibold text-slate-900 leading-snug">{ticket.title}</h1>

              <div className="mt-4 py-4 border-y border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-slate-500">Assignee</div>
                  <div className="mt-1 font-medium text-slate-900">{ticket.assigneeName}</div>
                </div>
                <div>
                  <div className="text-slate-500">Deadline</div>
                  <div className="mt-1 font-mono font-medium text-slate-900 tabular-nums">
                    {formatShortDate(ticket.deadline)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Tracked Time</div>
                  <div className="mt-1 font-mono font-medium text-slate-900 tabular-nums inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    {formatDuration(elapsed)}
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <div className="text-xs font-medium text-slate-500 mb-1.5">Instructions</div>
                <p className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-4">
                  {ticket.instructions || 'No additional instructions provided.'}
                </p>
              </div>

              {(ticket.proofUrl || ticket.completionNote) ? (
                <div className="mt-5 p-4 bg-emerald-50/60 border border-emerald-200 rounded-lg space-y-2 text-xs">
                  <div className="font-medium text-emerald-800">Submitted Proof of Work</div>
                  {ticket.proofUrl ? (
                    <a
                      href={ticket.proofUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[#1D4ED8] hover:underline break-all"
                    >
                      <span>{ticket.proofUrl}</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>
                  ) : null}
                  {ticket.completionNote ? (
                    <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">
                      {ticket.completionNote}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={!canStart || busy}
                  onClick={() => void handleStart()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium rounded-lg border transition-colors bg-[#1D4ED8] text-white border-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed min-h-[44px]"
                >
                  <Play className="w-4 h-4 shrink-0" />
                  <span>Confirm Received &amp; Start</span>
                </button>
                <button
                  type="button"
                  disabled={!canSubmit || busy}
                  onClick={() => setShowSubmitModal(true)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium rounded-lg border transition-colors bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed min-h-[44px]"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>Confirm Done &amp; Review</span>
                </button>
              </div>

              {(ticket.receivedConfirmedAt || ticket.workSubmittedAt || ticket.completedAt) ? (
                <div className="mt-5 pt-4 border-t border-slate-200 space-y-1.5 text-xs text-slate-600">
                  {ticket.receivedConfirmedAt ? (
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>
                        Receipt &amp; start confirmed:{' '}
                        <span className="font-mono tabular-nums">{formatDateTime(ticket.receivedConfirmedAt)}</span>
                      </span>
                    </div>
                  ) : null}
                  {ticket.workSubmittedAt ? (
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>
                        Submitted for review:{' '}
                        <span className="font-mono tabular-nums">{formatDateTime(ticket.workSubmittedAt)}</span>
                      </span>
                    </div>
                  ) : null}
                  {ticket.completedAt ? (
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>
                        Approved completed:{' '}
                        <span className="font-mono tabular-nums">{formatDateTime(ticket.completedAt)}</span>
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {showSubmitModal && ticket ? (
        <SubmitWorkModal
          ticketCode={ticket.code}
          ticketTitle={ticket.title}
          initialProofUrl={ticket.proofUrl}
          initialCompletionNote={ticket.completionNote}
          busy={busy}
          onCancel={() => setShowSubmitModal(false)}
          onSubmit={handleSubmit}
        />
      ) : null}
    </div>
  );
}
