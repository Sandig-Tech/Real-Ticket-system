import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, ORG_ID } from './firebase';
import { buildConfirmUrl, clip, generateId } from './format';
import { MAX_LEN } from '../types';

export interface ProviderStatus {
  sendgridConfigured: boolean;
  sendgridFromMasked: string;
  twilioConfigured: boolean;
  twilioFromMasked: string;
}

export interface ChannelDispatchResult {
  status: 'sent' | 'not_configured' | 'failed';
  message?: string;
}

export interface DispatchResponse {
  results: {
    email?: ChannelDispatchResult;
    sms?: ChannelDispatchResult;
  };
}

export interface LiveDispatchRequest {
  ticketId: string;
  ticketCode: string;
  ticketTitle: string;
  instructions?: string;
  deadline?: string;
  phaseLabel?: string;
  confirmToken: string;
  recipientName: string;
  recipientEmail?: string;
  recipientPhone?: string;
  channels: Array<'email' | 'sms'>;
  isNudge?: boolean;
  nudgeReason?: string;
  subject?: string;
  emailBody?: string;
  smsBody?: string;
}

const DEFAULT_STATUS: ProviderStatus = {
  sendgridConfigured: false,
  sendgridFromMasked: '',
  twilioConfigured: false,
  twilioFromMasked: '',
};

async function getIdToken(): Promise<string | null> {
  try {
    const user = auth.currentUser;
    if (!user) return null;
    return await user.getIdToken();
  } catch {
    return null;
  }
}

export async function fetchProviderStatus(): Promise<ProviderStatus> {
  const token = await getIdToken();
  if (!token) return DEFAULT_STATUS;
  try {
    const res = await fetch('/api/dispatch/status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return DEFAULT_STATUS;
    const data = (await res.json()) as Partial<ProviderStatus>;
    return {
      sendgridConfigured: Boolean(data.sendgridConfigured),
      sendgridFromMasked: data.sendgridFromMasked || '',
      twilioConfigured: Boolean(data.twilioConfigured),
      twilioFromMasked: data.twilioFromMasked || '',
    };
  } catch {
    return DEFAULT_STATUS;
  }
}

export async function dispatchLiveReminder(params: {
  request: LiveDispatchRequest;
  actorUid: string;
  actorName: string;
}): Promise<DispatchResponse> {
  const token = await getIdToken();
  if (!token) {
    throw new Error('Sign in required before dispatching outbound reminders.');
  }

  const confirmUrl = buildConfirmUrl(params.request.confirmToken);
  const res = await fetch('/api/dispatch/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ticketCode: params.request.ticketCode,
      ticketTitle: params.request.ticketTitle,
      instructions: params.request.instructions || '',
      deadline: params.request.deadline || '',
      phaseLabel: params.request.phaseLabel || '',
      confirmUrl,
      recipientName: params.request.recipientName,
      recipientEmail: params.request.recipientEmail || '',
      recipientPhone: params.request.recipientPhone || '',
      channels: params.request.channels,
      isNudge: Boolean(params.request.isNudge),
      nudgeReason: params.request.nudgeReason || '',
      subject: params.request.subject || '',
      emailBody: params.request.emailBody || '',
      smsBody: params.request.smsBody || '',
    }),
  });

  if (!res.ok) {
    let message = `Unable to dispatch reminders (${res.status}).`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) message = err.error;
    } catch {
      // Keep fallback
    }
    throw new Error(message);
  }

  const data = (await res.json()) as DispatchResponse;

  // Record successful live deliveries in the ticket's append-only activity log.
  const sentParts: string[] = [];
  if (data.results.email?.status === 'sent' && params.request.recipientEmail) {
    sentParts.push(`SendGrid email to ${params.request.recipientEmail}`);
  }
  if (data.results.sms?.status === 'sent' && params.request.recipientPhone) {
    sentParts.push(`Twilio SMS to ${params.request.recipientPhone}`);
  }
  if (sentParts.length > 0 && params.request.ticketId) {
    try {
      const evId = generateId('act');
      await setDoc(doc(db, 'tickets', params.request.ticketId, 'activity', evId), {
        orgId: ORG_ID,
        ticketId: params.request.ticketId,
        action: params.request.isNudge ? 'nudged' : 'reminded',
        actorUid: params.actorUid,
        actorName: clip(params.actorName, MAX_LEN.NAME),
        detail: clip(`Delivered live via ${sentParts.join(' and ')}.`, MAX_LEN.ACTIVITY_DETAIL),
        createdAt: serverTimestamp(),
      });
    } catch {
      // Outbound delivery already succeeded
    }
  }

  return data;
}

export function summarizeDispatchResult(
  data: DispatchResponse,
  recipientName: string
): { tone: 'success' | 'info' | 'error'; text: string } {
  const sent: string[] = [];
  const failed: string[] = [];
  const missing: string[] = [];

  if (data.results.email) {
    if (data.results.email.status === 'sent') sent.push('Email (SendGrid)');
    else if (data.results.email.status === 'failed') failed.push(`Email: ${data.results.email.message || 'failed'}`);
    else missing.push('SendGrid');
  }
  if (data.results.sms) {
    if (data.results.sms.status === 'sent') sent.push('SMS (Twilio)');
    else if (data.results.sms.status === 'failed') failed.push(`SMS: ${data.results.sms.message || 'failed'}`);
    else missing.push('Twilio');
  }

  if (sent.length > 0 && failed.length === 0) {
    return {
      tone: 'success',
      text: `Dispatched live ${sent.join(' & ')} to ${recipientName}.${
        missing.length > 0 ? ` (${missing.join(', ')} not configured yet.)` : ''
      }`,
    };
  }
  if (failed.length > 0 && sent.length === 0) {
    return { tone: 'error', text: failed.join(' · ') };
  }
  if (sent.length > 0 && failed.length > 0) {
    return { tone: 'info', text: `Sent ${sent.join(' & ')}. Issue: ${failed.join(' · ')}` };
  }
  return {
    tone: 'info',
    text: `Queued in Reminders & Inbox for ${recipientName}. Configure ${missing.join(' & ')} in Settings → Secrets for live delivery.`,
  };
}

export async function sendTestDispatch(
  channel: 'email' | 'sms',
  recipient: string
): Promise<ChannelDispatchResult> {
  const token = await getIdToken();
  if (!token) {
    throw new Error('Sign in required to send a test message.');
  }
  const res = await fetch('/api/dispatch/test', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ channel, recipient }),
  });
  const data = (await res.json()) as { result?: ChannelDispatchResult; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Test send failed (${res.status}).`);
  }
  return data.result || { status: 'failed', message: 'No response from provider.' };
}

export async function autoDispatchIfConfigured(params: {
  status: ProviderStatus;
  request: Omit<LiveDispatchRequest, 'channels'>;
  actorUid: string;
  actorName: string;
}): Promise<{ dispatched: boolean; tone: 'success' | 'info' | 'error'; text: string } | null> {
  const channels: Array<'email' | 'sms'> = [];
  if (params.status.sendgridConfigured && params.request.recipientEmail) channels.push('email');
  if (params.status.twilioConfigured && params.request.recipientPhone) channels.push('sms');
  if (channels.length === 0) return null;

  try {
    const res = await dispatchLiveReminder({
      request: { ...params.request, channels },
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    const summary = summarizeDispatchResult(res, params.request.recipientName);
    return {
      dispatched: res.results.email?.status === 'sent' || res.results.sms?.status === 'sent',
      ...summary,
    };
  } catch (err) {
    return {
      dispatched: false,
      tone: 'error',
      text: err instanceof Error ? err.message : 'Live dispatch failed.',
    };
  }
}

export interface BroadcastResponse {
  totalRecipients: number;
  emailConfigured: boolean;
  smsConfigured: boolean;
  emailSent: number;
  emailFailed: number;
  smsSent: number;
  smsFailed: number;
  sampleError?: string;
}

export async function broadcastAnnouncement(params: {
  title: string;
  body: string;
  priority: 'normal' | 'important' | 'urgent';
  departmentLabel: string;
  channels: Array<'email' | 'sms'>;
  recipients: Array<{ name: string; email?: string; phone?: string }>;
}): Promise<BroadcastResponse> {
  const token = await getIdToken();
  if (!token) {
    throw new Error('Sign in required to broadcast announcements.');
  }
  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const res = await fetch('/api/dispatch/broadcast', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ...params,
      appUrl,
    }),
  });
  const data = (await res.json()) as BroadcastResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Broadcast failed (${res.status}).`);
  }
  return data;
}
