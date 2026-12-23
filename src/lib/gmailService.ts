import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, getGmailAccessToken, ORG_ID } from './firebase';
import { buildConfirmUrl, clip, formatShortDate, generateId } from './format';
import { MAX_LEN } from '../types';

export class GmailAuthError extends Error {
  constructor(message = 'Gmail permission expired or not connected. Please reconnect Gmail.') {
    super(message);
    this.name = 'GmailAuthError';
  }
}

export interface EmailDraftPayload {
  ticketId: string;
  ticketCode: string;
  ticketTitle: string;
  phaseLabel?: string;
  instructions?: string;
  deadline?: string;
  recipientName: string;
  recipientEmail: string;
  confirmToken: string;
  subject?: string;
  bodyText?: string;
  isNudge?: boolean;
  nudgeReason?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeMimeHeader(value: string): string {
  const safe = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(safe)) return safe;
  return `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(safe)))}?=`;
}

export function buildDefaultEmailSubject(draft: EmailDraftPayload): string {
  if (draft.subject && draft.subject.trim()) return draft.subject.trim();
  const phaseSuffix = draft.phaseLabel ? ` (Phase ${draft.phaseLabel})` : '';
  return draft.isNudge
    ? `TaskFlow reminder: ${draft.ticketTitle} (${draft.ticketCode})${phaseSuffix}`
    : `TaskFlow: ${draft.ticketCode} assigned — ${draft.ticketTitle}${phaseSuffix}`;
}

export function buildDefaultEmailText(draft: EmailDraftPayload): string {
  if (draft.bodyText && draft.bodyText.trim()) return draft.bodyText.trim();
  const url = buildConfirmUrl(draft.confirmToken);
  const startUrl = buildConfirmUrl(draft.confirmToken, 'start');
  const doneUrl = buildConfirmUrl(draft.confirmToken, 'done');
  const dueText = formatShortDate(draft.deadline);
  const phaseSuffix = draft.phaseLabel ? ` (Phase ${draft.phaseLabel})` : '';
  const nudgeLine = draft.nudgeReason ? `\nNote: ${draft.nudgeReason}.` : '';
  return `Hi ${draft.recipientName},\n\n${
    draft.isNudge
      ? `This is a reminder about your assigned task ${draft.ticketCode}: ${draft.ticketTitle}${phaseSuffix}.${nudgeLine}`
      : `You have been assigned task ${draft.ticketCode}: ${draft.ticketTitle}${phaseSuffix}.`
  }\n\nDeadline: ${dueText}\nInstructions: ${draft.instructions || 'See ticket details for full scope.'}\n\nConfirm received and start work:\n${startUrl}\n\nMark work done and submit for review:\n${doneUrl}\n\nOpen task details:\n${url}\n\n---\nYou received this notification because you are assigned to ${draft.ticketCode} in TaskFlow.`;
}

function buildEmailHtml(draft: EmailDraftPayload): string {
  const url = buildConfirmUrl(draft.confirmToken);
  const startUrl = buildConfirmUrl(draft.confirmToken, 'start');
  const doneUrl = buildConfirmUrl(draft.confirmToken, 'done');
  const dueText = formatShortDate(draft.deadline);
  const phaseSuffix = draft.phaseLabel ? ` (Phase ${escapeHtml(draft.phaseLabel)})` : '';
  const greeting = draft.isNudge
    ? `This is a quick reminder about your assigned task <strong>${escapeHtml(draft.ticketCode)}</strong>${phaseSuffix}.`
    : `You have been assigned task <strong>${escapeHtml(draft.ticketCode)}</strong>${phaseSuffix}.`;
  const instructionsHtml = escapeHtml(draft.instructions || 'See ticket details for full scope.').replace(
    /\n/g,
    '<br />'
  );
  const nudgeHtml = draft.nudgeReason
    ? `<p style="margin:12px 0;font-size:13px;color:#92400e;">Note: ${escapeHtml(draft.nudgeReason)}</p>`
    : '';

  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:16px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;line-height:1.5;">
    <div style="max-width:560px;margin:0 auto;border:1px solid #e5e7eb;border-radius:10px;padding:24px;">
      <p style="margin:0 0 16px;font-size:14px;font-weight:600;color:#111827;">TaskFlow Notification</p>
      <p style="margin:0 0 10px;font-size:14px;color:#111827;">Hi ${escapeHtml(draft.recipientName)},</p>
      <p style="margin:0 0 16px;font-size:14px;color:#374151;">${greeting}</p>
      ${nudgeHtml}
      <div style="padding:14px 16px;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:20px;">
        <p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#111827;">${escapeHtml(draft.ticketTitle)}</p>
        <p style="margin:0 0 10px;font-size:13px;color:#4b5563;">Deadline: ${escapeHtml(dueText)}</p>
        <p style="margin:0;font-size:13px;color:#374151;">${instructionsHtml}</p>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#374151;">Please confirm receipt when you begin, or submit when finished:</p>
      <p style="margin:0 0 16px;">
        <a href="${escapeHtml(startUrl)}" style="display:inline-block;padding:10px 16px;margin:0 8px 8px 0;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Confirm Received &amp; Start</a>
        <a href="${escapeHtml(doneUrl)}" style="display:inline-block;padding:10px 16px;margin:0 0 8px 0;background:#047857;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Mark Done &amp; Submit</a>
      </p>
      <p style="margin:0 0 16px;font-size:12px;color:#4b5563;">Direct link: <a href="${escapeHtml(url)}" style="color:#1d4ed8;word-break:break-all;">${escapeHtml(url)}</a></p>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0;" />
      <p style="margin:0;font-size:12px;color:#6b7280;">You received this transactional notification because you are assigned to ${escapeHtml(draft.ticketCode)} in TaskFlow.</p>
    </div>
  </body>
</html>`;
}

export function buildSmsHref(smsNumber: string, messageBody: string): string {
  const cleaned = smsNumber.replace(/[^\d+]/g, '');
  const encoded = encodeURIComponent(messageBody);
  return cleaned ? `sms:${cleaned}?body=${encoded}` : `sms:?body=${encoded}`;
}

export async function sendTicketEmailViaGmail(params: {
  draft: EmailDraftPayload;
  actorUid: string;
  actorName: string;
  accessToken?: string | null;
}): Promise<{ id: string }> {
  const token = params.accessToken ?? getGmailAccessToken();
  if (!token) {
    throw new GmailAuthError();
  }

  const toEmail = params.draft.recipientEmail.trim().replace(/[\r\n]+/g, '');
  if (!toEmail || !toEmail.includes('@')) {
    throw new Error('A valid recipient Gmail address is required.');
  }

  const subject = buildDefaultEmailSubject(params.draft);
  const plainText = buildDefaultEmailText(params.draft);
  const htmlBody = buildEmailHtml(params.draft);
  const boundary = `taskflow_${Date.now()}_${Math.random().toString(16).slice(2)}`;

  const mimeMessage = [
    `To: ${toEmail}`,
    `Subject: ${encodeMimeHeader(subject)}`,
    'X-Auto-Response-Suppress: OOF, AutoReply',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    plainText,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    '',
    htmlBody,
    '',
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw: encodeBase64Url(mimeMessage),
    }),
  });

  if (res.status === 401 || res.status === 403) {
    throw new GmailAuthError(
      res.status === 403
        ? 'Gmail send permission was not granted. Please reconnect Gmail and allow sending email.'
        : 'Gmail session expired. Please reconnect Gmail to send this email.'
    );
  }

  if (!res.ok) {
    let errMsg = `Gmail API error (${res.status}).`;
    try {
      const data = (await res.json()) as { error?: { message?: string } };
      if (data.error?.message) errMsg = data.error.message;
    } catch {
      // Ignore JSON parse errors
    }
    throw new Error(errMsg);
  }

  const data = (await res.json()) as { id: string };

  // Record delivery in the ticket's append-only activity log (non-blocking if logging fails).
  try {
    const evId = generateId('act');
    await setDoc(doc(db, 'tickets', params.draft.ticketId, 'activity', evId), {
      orgId: ORG_ID,
      ticketId: params.draft.ticketId,
      action: params.draft.isNudge ? 'nudged' : 'reminded',
      actorUid: params.actorUid,
      actorName: clip(params.actorName, MAX_LEN.NAME),
      detail: clip(`Sent real email via Gmail to ${toEmail}.`, MAX_LEN.ACTIVITY_DETAIL),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Email already delivered successfully via Gmail API.
  }

  return data;
}
