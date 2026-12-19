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
  const prefix = draft.isNudge ? 'Follow-Up Nudge' : 'Assigned';
  return `[${draft.ticketCode}] ${prefix}: ${draft.ticketTitle}${phaseSuffix}`;
}

export function buildDefaultEmailText(draft: EmailDraftPayload): string {
  if (draft.bodyText && draft.bodyText.trim()) return draft.bodyText.trim();
  const url = buildConfirmUrl(draft.confirmToken);
  const dueText = formatShortDate(draft.deadline);
  const phaseSuffix = draft.phaseLabel ? ` (Phase ${draft.phaseLabel})` : '';
  const nudgeLine = draft.nudgeReason ? `\nStatus alert: ${draft.nudgeReason}.` : '';
  return `Hi ${draft.recipientName},\n\n${
    draft.isNudge
      ? `Friendly follow-up on ticket ${draft.ticketCode}: ${draft.ticketTitle}${phaseSuffix}.${nudgeLine}`
      : `You have been assigned ticket ${draft.ticketCode}: ${draft.ticketTitle}${phaseSuffix}.`
  }\n\nDeadline: ${dueText}\nInstructions: ${draft.instructions || 'See ticket details for full scope.'}\n\nOpen your confirmation link to:\n1. Confirm Received & Start Work (starts live tracking)\n2. Confirm Work Done & Open for Review (submits work with optional proof link)\n\n${url}`;
}

function buildEmailHtml(draft: EmailDraftPayload): string {
  const url = buildConfirmUrl(draft.confirmToken);
  const dueText = formatShortDate(draft.deadline);
  const phaseSuffix = draft.phaseLabel ? ` · Phase ${escapeHtml(draft.phaseLabel)}` : '';
  const greeting = draft.isNudge
    ? `Friendly follow-up on ticket <strong>${escapeHtml(draft.ticketCode)}</strong>${phaseSuffix}.`
    : `You have been assigned ticket <strong>${escapeHtml(draft.ticketCode)}</strong>${phaseSuffix}.`;
  const instructionsHtml = escapeHtml(draft.instructions || 'See ticket details for full scope.').replace(
    /\n/g,
    '<br />'
  );
  const nudgeHtml = draft.nudgeReason
    ? `<p style="margin:12px 0;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;color:#92400e;font-size:13px;">Status alert: ${escapeHtml(draft.nudgeReason)}</p>`
    : '';

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
      <div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:16px;">TaskFlow</div>
      <p style="margin:0 0 8px;font-size:14px;">Hi ${escapeHtml(draft.recipientName)},</p>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;">${greeting}</p>
      ${nudgeHtml}
      <div style="padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;">
        <div style="font-size:15px;font-weight:600;color:#0f172a;margin-bottom:6px;">${escapeHtml(draft.ticketTitle)}</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:10px;">Deadline: <strong style="color:#0f172a;">${escapeHtml(dueText)}</strong></div>
        <div style="font-size:13px;color:#334155;line-height:1.5;">${instructionsHtml}</div>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">Use your TaskFlow link below to confirm receipt or submit your finished work:</p>
      <table cellpadding="0" cellspacing="0" border="0" style="margin-bottom:16px;">
        <tr>
          <td style="padding-right:10px;padding-bottom:8px;">
            <a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 16px;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:8px;">Confirm Received &amp; Start Work</a>
          </td>
          <td style="padding-bottom:8px;">
            <a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 16px;background:#059669;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:8px;">Confirm Work Done &amp; Review</a>
          </td>
        </tr>
      </table>
      <p style="margin:0;font-size:12px;color:#64748b;">Or copy this link: <a href="${escapeHtml(url)}" style="color:#1d4ed8;">${escapeHtml(url)}</a></p>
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
