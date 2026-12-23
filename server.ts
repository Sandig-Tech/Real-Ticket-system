import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Load non-secret Firebase project metadata from firebase-applet-config.json
interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
let firebaseConfig: FirebaseAppletConfig = {};
try {
  firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
} catch {
  firebaseConfig = {};
}

const FIREBASE_PROJECT_ID = firebaseConfig.projectId || '';
const FIRESTORE_DB_ID = firebaseConfig.firestoreDatabaseId || '(default)';

// Initialize Firebase Admin solely for stateless verifyIdToken() (no IAM required).
const adminApp = FIREBASE_PROJECT_ID
  ? getApps().length
    ? getApp()
    : initializeApp({ projectId: FIREBASE_PROJECT_ID })
  : null;

// ---------------------------------------------------------------------------
// Config helpers (secrets stay strictly on the server)
// ---------------------------------------------------------------------------
function getSendGridConfig() {
  const apiKey = (process.env.SENDGRID_API_KEY || '').trim();
  const fromEmail = (process.env.SENDGRID_FROM_EMAIL || '').trim();
  const fromName = (process.env.SENDGRID_FROM_NAME || 'TaskFlow').trim() || 'TaskFlow';
  const replyToEnv = (process.env.SENDGRID_REPLY_TO || '').trim();
  return {
    apiKey,
    fromEmail,
    fromName,
    replyTo: isValidEmail(replyToEnv) ? replyToEnv : '',
    configured: Boolean(apiKey && fromEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)),
  };
}

function getTwilioConfig() {
  const accountSid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const authToken = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  const fromNumber = (process.env.TWILIO_FROM_NUMBER || '').trim();
  return {
    accountSid,
    authToken,
    fromNumber,
    configured: Boolean(accountSid && authToken && fromNumber),
  };
}

function rewriteDevToPublicOrigin(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.startsWith('ais-dev-')) {
      u.hostname = 'ais-pre-' + u.hostname.slice('ais-dev-'.length);
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function resolvePublicOrigin(req: Request, requestedUrl?: string): string {
  const envUrl = clipStr(process.env.APP_URL, 300);
  if (envUrl && isSafeHttpUrl(envUrl)) {
    return new URL(rewriteDevToPublicOrigin(envUrl)).origin;
  }
  if (requestedUrl && isSafeHttpUrl(requestedUrl)) {
    return new URL(rewriteDevToPublicOrigin(requestedUrl)).origin;
  }
  const host = req.get('x-forwarded-host') || req.get('host') || 'localhost:3000';
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  const fallback = `${proto}://${host}`;
  if (isSafeHttpUrl(fallback)) {
    return new URL(rewriteDevToPublicOrigin(fallback)).origin;
  }
  return '';
}

function sanitizeConfirmUrl(rawUrl: string, req: Request): string {
  if (!isSafeHttpUrl(rawUrl)) return '';
  try {
    const envOrigin = resolvePublicOrigin(req);
    const parsed = new URL(rewriteDevToPublicOrigin(rawUrl));
    if (process.env.APP_URL && envOrigin) {
      const target = new URL(envOrigin);
      parsed.protocol = target.protocol;
      parsed.host = target.host;
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  if (digits.length <= 4) return '****';
  return `${digits.slice(0, 2)}***${digits.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Input validation & safe formatting
// ---------------------------------------------------------------------------
function clipStr(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isValidEmail(email: string): boolean {
  return email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizePhone(raw: string): string | null {
  const cleaned = raw.replace(/[\s().-]/g, '');
  if (!/^\+?[1-9]\d{6,14}$/.test(cleaned)) return null;
  return cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
}

function isSafeHttpUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDeadline(iso: string): string {
  if (!iso) return 'No deadline set';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Auth & RBAC middleware (no IAM required)
// ---------------------------------------------------------------------------
interface AuthedRequest extends Request {
  user?: DecodedIdToken;
  idToken?: string;
}

async function requireVerifiedUser(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!adminApp) {
    res.status(503).json({ error: 'Authentication service is not configured.' });
    return;
  }
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization bearer token.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid bearer token.' });
    return;
  }
  try {
    const decoded = await getAuth(adminApp).verifyIdToken(token);
    if (decoded.email_verified !== true) {
      res.status(403).json({ error: 'Verified email account required.' });
      return;
    }
    req.user = decoded;
    req.idToken = token;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired sign-in token. Please sign in again.' });
  }
}

// Checks the caller's role in Firestore using their own ID token (enforces firestore.rules).
async function callerIsManager(uid: string, idToken: string): Promise<boolean> {
  if (!FIREBASE_PROJECT_ID) return false;
  const dbSegment = encodeURIComponent(FIRESTORE_DB_ID);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${dbSegment}/documents/users/${encodeURIComponent(uid)}`;
  try {
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!resp.ok) return false;
    const docData = (await resp.json()) as {
      fields?: { role?: { stringValue?: string } };
    };
    return docData.fields?.role?.stringValue === 'manager';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Outbound providers
// ---------------------------------------------------------------------------
interface ChannelResult {
  status: 'sent' | 'not_configured' | 'failed';
  message?: string;
}

interface DispatchEmailArgs {
  to: string;
  recipientName: string;
  ticketCode: string;
  ticketTitle: string;
  instructions: string;
  deadline: string;
  phaseLabel: string;
  confirmUrl: string;
  replyTo?: string;
  isNudge: boolean;
  nudgeReason: string;
  customSubject: string;
  customBody: string;
}

function appendActionParam(rawUrl: string, action: 'start' | 'done'): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('action', action);
    return u.toString();
  } catch {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}action=${action}`;
  }
}

async function sendViaSendGrid(args: DispatchEmailArgs): Promise<ChannelResult> {
  const sg = getSendGridConfig();
  if (!sg.configured) {
    return {
      status: 'not_configured',
      message: 'SendGrid is not configured. Add SENDGRID_API_KEY and SENDGRID_FROM_EMAIL in Settings → Secrets.',
    };
  }
  if (!isValidEmail(args.to)) {
    return { status: 'failed', message: 'Recipient email address is invalid.' };
  }

  const phaseSuffix = args.phaseLabel ? ` (Phase ${args.phaseLabel})` : '';
  const subject = (
    args.customSubject ||
    (args.isNudge
      ? `TaskFlow reminder: ${args.ticketTitle} (${args.ticketCode})${phaseSuffix}`
      : `TaskFlow: ${args.ticketCode} assigned — ${args.ticketTitle}${phaseSuffix}`)
  )
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200);
  const dueText = formatDeadline(args.deadline);
  const startUrl = appendActionParam(args.confirmUrl, 'start');
  const doneUrl = appendActionParam(args.confirmUrl, 'done');

  const plainText =
    args.customBody ||
    `Hi ${args.recipientName},\n\n${
      args.isNudge
        ? `This is a reminder about your assigned task ${args.ticketCode}: ${args.ticketTitle}${phaseSuffix}.${
            args.nudgeReason ? `\nNote: ${args.nudgeReason}.` : ''
          }`
        : `You have been assigned task ${args.ticketCode}: ${args.ticketTitle}${phaseSuffix}.`
    }\n\nDeadline: ${dueText}\nInstructions: ${
      args.instructions || 'See ticket details for full scope.'
    }\n\nConfirm received and start work:\n${startUrl}\n\nMark work done and submit for review:\n${doneUrl}\n\nOpen task details:\n${args.confirmUrl}\n\n---\nYou received this notification because you are assigned to ${args.ticketCode} in TaskFlow.`;

  const safePhase = args.phaseLabel ? ` (Phase ${escapeHtml(args.phaseLabel)})` : '';
  const greeting = args.isNudge
    ? `This is a quick reminder about your assigned task <strong>${escapeHtml(args.ticketCode)}</strong>${safePhase}.`
    : `You have been assigned task <strong>${escapeHtml(args.ticketCode)}</strong>${safePhase}.`;
  const nudgeBlock = args.nudgeReason
    ? `<p style="margin:12px 0;font-size:13px;color:#92400e;">Note: ${escapeHtml(
        args.nudgeReason
      )}</p>`
    : '';
  const instructionsHtml = escapeHtml(
    args.instructions || 'See ticket details for full scope.'
  ).replace(/\n/g, '<br />');
  const safeStartUrl = escapeHtml(startUrl);
  const safeDoneUrl = escapeHtml(doneUrl);
  const safeConfirmUrl = escapeHtml(args.confirmUrl);

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:16px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;line-height:1.5;">
    <div style="max-width:560px;margin:0 auto;border:1px solid #e5e7eb;border-radius:10px;padding:24px;">
      <p style="margin:0 0 16px;font-size:14px;font-weight:600;color:#111827;">TaskFlow Notification</p>
      <p style="margin:0 0 10px;font-size:14px;color:#111827;">Hi ${escapeHtml(args.recipientName)},</p>
      <p style="margin:0 0 16px;font-size:14px;color:#374151;">${greeting}</p>
      ${nudgeBlock}
      <div style="padding:14px 16px;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:20px;">
        <p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#111827;">${escapeHtml(
          args.ticketTitle
        )}</p>
        <p style="margin:0 0 10px;font-size:13px;color:#4b5563;">Deadline: ${escapeHtml(dueText)}</p>
        <p style="margin:0;font-size:13px;color:#374151;">${instructionsHtml}</p>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#374151;">Please confirm receipt when you begin, or submit when finished:</p>
      <p style="margin:0 0 16px;">
        <a href="${safeStartUrl}" style="display:inline-block;padding:10px 16px;margin:0 8px 8px 0;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Confirm Received &amp; Start</a>
        <a href="${safeDoneUrl}" style="display:inline-block;padding:10px 16px;margin:0 0 8px 0;background:#047857;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Mark Done &amp; Submit</a>
      </p>
      <p style="margin:0 0 16px;font-size:12px;color:#4b5563;">Direct link: <a href="${safeConfirmUrl}" style="color:#1d4ed8;word-break:break-all;">${safeConfirmUrl}</a></p>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0;" />
      <p style="margin:0;font-size:12px;color:#6b7280;">You received this transactional notification because you are assigned to ${escapeHtml(
        args.ticketCode
      )} in TaskFlow.</p>
    </div>
  </body>
</html>`;

  const replyToEmail = (args.replyTo && isValidEmail(args.replyTo) ? args.replyTo : sg.replyTo) || '';
  const payload: Record<string, unknown> = {
    personalizations: [{ to: [{ email: args.to, name: args.recipientName || undefined }] }],
    from: { email: sg.fromEmail, name: sg.fromName },
    subject,
    headers: {
      'X-Auto-Response-Suppress': 'OOF, AutoReply',
    },
    tracking_settings: {
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
      subscription_tracking: { enable: false },
    },
    content: [
      { type: 'text/plain', value: plainText },
      { type: 'text/html', value: html },
    ],
  };
  if (replyToEmail) {
    payload.reply_to = { email: replyToEmail };
  }

  try {
    const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (resp.ok) {
      return { status: 'sent', message: `Email delivered via SendGrid to ${args.to}.` };
    }
    let detail = `SendGrid rejected the request (${resp.status}).`;
    try {
      const errJson = (await resp.json()) as { errors?: Array<{ message?: string }> };
      const first = errJson.errors?.[0]?.message;
      if (first) detail = first.slice(0, 220);
    } catch {
      // Keep generic detail
    }
    return { status: 'failed', message: detail };
  } catch {
    return { status: 'failed', message: 'Unable to reach SendGrid right now. Please try again.' };
  }
}

interface DispatchSmsArgs {
  to: string;
  ticketCode: string;
  ticketTitle: string;
  deadline: string;
  phaseLabel: string;
  confirmUrl: string;
  isNudge: boolean;
  nudgeReason: string;
  customBody: string;
}

async function sendViaTwilio(args: DispatchSmsArgs): Promise<ChannelResult> {
  const tw = getTwilioConfig();
  if (!tw.configured) {
    return {
      status: 'not_configured',
      message:
        'Twilio is not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER in Settings → Secrets.',
    };
  }
  const normalizedTo = normalizePhone(args.to);
  if (!normalizedTo) {
    return {
      status: 'failed',
      message: 'Recipient phone number must include country code (e.g., +15551234567).',
    };
  }

  const phaseSuffix = args.phaseLabel ? ` (Phase ${args.phaseLabel})` : '';
  const dueText = formatDeadline(args.deadline);
  const body = (
    args.customBody ||
    `TaskFlow ${args.isNudge ? 'NUDGE ' : ''}${args.ticketCode}${phaseSuffix}: "${args.ticketTitle}" due ${dueText}.${
      args.nudgeReason ? ` (${args.nudgeReason})` : ''
    } Confirm Start or Done: ${args.confirmUrl}`
  ).slice(0, 1200);

  const authBasic = Buffer.from(`${tw.accountSid}:${tw.authToken}`).toString('base64');
  const form = new URLSearchParams({
    To: normalizedTo,
    From: tw.fromNumber,
    Body: body,
  });

  try {
    const resp = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(tw.accountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authBasic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      }
    );
    if (resp.ok) {
      return { status: 'sent', message: `SMS dispatched via Twilio to ${normalizedTo}.` };
    }
    let detail = `Twilio rejected the request (${resp.status}).`;
    try {
      const errJson = (await resp.json()) as { message?: string };
      if (errJson.message) detail = errJson.message.slice(0, 220);
    } catch {
      // Keep generic detail
    }
    return { status: 'failed', message: detail };
  } catch {
    return { status: 'failed', message: 'Unable to reach Twilio right now. Please try again.' };
  }
}

async function sendAnnouncementViaSendGrid(args: {
  to: string;
  recipientName: string;
  title: string;
  body: string;
  priority: 'normal' | 'important' | 'urgent';
  departmentLabel: string;
  appUrl: string;
  replyTo?: string;
}): Promise<ChannelResult> {
  const sg = getSendGridConfig();
  if (!sg.configured) {
    return { status: 'not_configured', message: 'SendGrid is not configured.' };
  }
  if (!isValidEmail(args.to)) {
    return { status: 'failed', message: 'Recipient email address is invalid.' };
  }

  const priorityLabel =
    args.priority === 'urgent'
      ? 'Urgent update'
      : args.priority === 'important'
        ? 'Important update'
        : 'Team update';
  const subject = `TaskFlow: ${args.title}`.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const safeTitle = escapeHtml(args.title);
  const safeBody = escapeHtml(args.body).replace(/\n/g, '<br />');
  const safeDept = escapeHtml(args.departmentLabel || 'Company-wide');
  const safeAppUrl = escapeHtml(args.appUrl);

  const plainText = `Hi ${args.recipientName},\n\n${priorityLabel} (${args.departmentLabel || 'Company-wide'})\n\n${args.title}\n\n${args.body}\n\nOpen TaskFlow to mark as read:\n${args.appUrl}\n\n---\nYou received this notification as a member of TaskFlow.`;
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:16px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;line-height:1.5;">
    <div style="max-width:560px;margin:0 auto;border:1px solid #e5e7eb;border-radius:10px;padding:24px;">
      <p style="margin:0 0 12px;font-size:14px;font-weight:600;color:#111827;">TaskFlow Notification</p>
      <p style="margin:0 0 4px;font-size:12px;color:#4b5563;">${priorityLabel} · ${safeDept}</p>
      <h2 style="margin:0 0 12px;font-size:17px;font-weight:600;color:#111827;">${safeTitle}</h2>
      <p style="margin:0 0 10px;font-size:14px;">Hi ${escapeHtml(args.recipientName)},</p>
      <div style="padding:14px 16px;border:1px solid #e5e7eb;border-radius:8px;font-size:14px;color:#374151;margin-bottom:20px;">${safeBody}</div>
      <p style="margin:0 0 12px;">
        <a href="${safeAppUrl}" style="display:inline-block;padding:10px 16px;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Open &amp; Acknowledge</a>
      </p>
      <p style="margin:0 0 16px;font-size:12px;color:#4b5563;">Direct link: <a href="${safeAppUrl}" style="color:#1d4ed8;word-break:break-all;">${safeAppUrl}</a></p>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0;" />
      <p style="margin:0;font-size:12px;color:#6b7280;">You received this transactional notification as a member of TaskFlow.</p>
    </div>
  </body>
</html>`;

  const replyToEmail = (args.replyTo && isValidEmail(args.replyTo) ? args.replyTo : sg.replyTo) || '';
  const payload: Record<string, unknown> = {
    personalizations: [{ to: [{ email: args.to, name: args.recipientName || undefined }] }],
    from: { email: sg.fromEmail, name: sg.fromName },
    subject,
    headers: {
      'X-Auto-Response-Suppress': 'OOF, AutoReply',
    },
    tracking_settings: {
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
      subscription_tracking: { enable: false },
    },
    content: [
      { type: 'text/plain', value: plainText },
      { type: 'text/html', value: html },
    ],
  };
  if (replyToEmail) {
    payload.reply_to = { email: replyToEmail };
  }

  try {
    const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      return { status: 'sent' };
    }
    let detail = `SendGrid rejected the request (${resp.status}).`;
    try {
      const errJson = (await resp.json()) as { errors?: Array<{ message?: string }> };
      const first = errJson.errors?.[0]?.message;
      if (first) detail = first.slice(0, 220);
    } catch {
      // Keep fallback
    }
    return { status: 'failed', message: detail };
  } catch {
    return { status: 'failed', message: 'Unable to reach SendGrid right now.' };
  }
}

// ---------------------------------------------------------------------------
// Express App
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Readiness check (no secrets exposed)
app.get('/api/dispatch/status', requireVerifiedUser, (_req: AuthedRequest, res: Response) => {
  const sg = getSendGridConfig();
  const tw = getTwilioConfig();
  res.json({
    sendgridConfigured: sg.configured,
    sendgridFromMasked: sg.configured ? maskEmail(sg.fromEmail) : '',
    twilioConfigured: tw.configured,
    twilioFromMasked: tw.configured ? maskPhone(tw.fromNumber) : '',
  });
});

// Outbound email + SMS dispatch (manager role verified against Firestore rules)
app.post('/api/dispatch/send', requireVerifiedUser, async (req: AuthedRequest, res: Response) => {
  const uid = req.user?.uid;
  const idToken = req.idToken;
  if (!uid || !idToken) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const isMgr = await callerIsManager(uid, idToken);
  if (!isMgr) {
    res.status(403).json({ error: 'Only workspace managers can dispatch outbound reminders.' });
    return;
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const rawChannels = Array.isArray(body.channels) ? body.channels : [];
  const channels = new Set(
    rawChannels.filter((c): c is 'email' | 'sms' => c === 'email' || c === 'sms')
  );
  if (channels.size === 0) {
    res.status(400).json({ error: 'Select at least one channel (email or sms).' });
    return;
  }

  const ticketCode = clipStr(body.ticketCode, 32) || 'TASK';
  const ticketTitle = clipStr(body.ticketTitle, 140);
  if (!ticketTitle) {
    res.status(400).json({ error: 'ticketTitle is required.' });
    return;
  }

  const rawConfirmUrl = clipStr(body.confirmUrl, 500);
  const confirmUrl = sanitizeConfirmUrl(rawConfirmUrl, req);
  if (!isSafeHttpUrl(confirmUrl)) {
    res.status(400).json({ error: 'A valid http(s) confirmUrl is required.' });
    return;
  }

  const recipientName = clipStr(body.recipientName, 100) || 'Team Member';
  const recipientEmail = clipStr(body.recipientEmail, 160);
  const recipientPhone = clipStr(body.recipientPhone, 40);
  const instructions = clipStr(body.instructions, 3000);
  const deadline = clipStr(body.deadline, 40);
  const phaseLabel = clipStr(body.phaseLabel, 40);
  const isNudge = body.isNudge === true;
  const nudgeReason = clipStr(body.nudgeReason, 160);
  const customSubject = clipStr(body.subject, 200);
  const customEmailBody = clipStr(body.emailBody, 4000);
  const customSmsBody = clipStr(body.smsBody, 1200);

  const results: { email?: ChannelResult; sms?: ChannelResult } = {};
  const tasks: Array<Promise<void>> = [];

  if (channels.has('email')) {
    tasks.push(
      sendViaSendGrid({
        to: recipientEmail,
        recipientName,
        ticketCode,
        ticketTitle,
        instructions,
        deadline,
        phaseLabel,
        confirmUrl,
        replyTo: req.user?.email,
        isNudge,
        nudgeReason,
        customSubject,
        customBody: customEmailBody,
      }).then((r) => {
        results.email = r;
      })
    );
  }

  if (channels.has('sms')) {
    tasks.push(
      sendViaTwilio({
        to: recipientPhone,
        ticketCode,
        ticketTitle,
        deadline,
        phaseLabel,
        confirmUrl,
        isNudge,
        nudgeReason,
        customBody: customSmsBody,
      }).then((r) => {
        results.sms = r;
      })
    );
  }

  await Promise.all(tasks);
  res.json({ results });
});

// Test sender route (manager role verified against Firestore rules)
app.post('/api/dispatch/test', requireVerifiedUser, async (req: AuthedRequest, res: Response) => {
  const uid = req.user?.uid;
  const idToken = req.idToken;
  if (!uid || !idToken) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const isMgr = await callerIsManager(uid, idToken);
  if (!isMgr) {
    res.status(403).json({ error: 'Only workspace managers can send provider test messages.' });
    return;
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const channel = body.channel === 'email' || body.channel === 'sms' ? body.channel : null;
  const recipient = clipStr(body.recipient, 160);
  if (!channel || !recipient) {
    res.status(400).json({ error: 'Channel (email or sms) and recipient are required.' });
    return;
  }

  const safeUrl = resolvePublicOrigin(req) || 'https://example.com';

  if (channel === 'email') {
    const result = await sendViaSendGrid({
      to: recipient,
      recipientName: req.user?.name || 'Manager',
      ticketCode: 'TEST',
      ticketTitle: 'TaskFlow SendGrid Delivery Test',
      instructions: 'This test confirms your SendGrid API key and verified sender address are working properly.',
      deadline: new Date().toISOString(),
      phaseLabel: '',
      confirmUrl: safeUrl,
      replyTo: req.user?.email,
      isNudge: false,
      nudgeReason: '',
      customSubject: 'TaskFlow: Email delivery test',
      customBody: `Your TaskFlow SendGrid email integration is working. Sent at ${new Date().toISOString()}.`,
    });
    res.json({ result });
    return;
  }

  const result = await sendViaTwilio({
    to: recipient,
    ticketCode: 'TEST',
    ticketTitle: 'Twilio Delivery Test',
    deadline: new Date().toISOString(),
    phaseLabel: '',
    confirmUrl: safeUrl,
    isNudge: false,
    nudgeReason: '',
    customBody: 'TaskFlow test SMS: your Twilio integration is connected and ready to dispatch ticket reminders.',
  });
  res.json({ result });
});

// Announcement Email & SMS broadcast (manager role verified against Firestore rules)
app.post('/api/dispatch/broadcast', requireVerifiedUser, async (req: AuthedRequest, res: Response) => {
  const uid = req.user?.uid;
  const idToken = req.idToken;
  if (!uid || !idToken) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const isMgr = await callerIsManager(uid, idToken);
  if (!isMgr) {
    res.status(403).json({ error: 'Only workspace managers can broadcast announcements.' });
    return;
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const rawChannels = Array.isArray(body.channels) ? body.channels : [];
  const channels = new Set(
    rawChannels.filter((c): c is 'email' | 'sms' => c === 'email' || c === 'sms')
  );
  if (channels.size === 0) {
    res.status(400).json({ error: 'Select at least one channel (email or sms).' });
    return;
  }

  const title = clipStr(body.title, 140);
  const message = clipStr(body.body, 3000);
  if (!title || !message) {
    res.status(400).json({ error: 'Announcement title and body are required.' });
    return;
  }

  const priority =
    body.priority === 'urgent' || body.priority === 'important' ? body.priority : 'normal';
  const departmentLabel = clipStr(body.departmentLabel, 80) || 'Company-wide';

  const rawRecipients = Array.isArray(body.recipients) ? body.recipients.slice(0, 100) : [];
  const recipients = rawRecipients
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      name: clipStr(item.name, 100) || 'Team Member',
      email: clipStr(item.email, 160),
      phone: clipStr(item.phone, 40),
    }));

  if (recipients.length === 0) {
    res.status(400).json({ error: 'No matching recipients found for this audience.' });
    return;
  }

  const requestedOrigin = clipStr(body.appUrl, 300);
  const appUrl = resolvePublicOrigin(req, requestedOrigin) || 'https://example.com';

  const sg = getSendGridConfig();
  const tw = getTwilioConfig();
  let emailSent = 0;
  let emailFailed = 0;
  let smsSent = 0;
  let smsFailed = 0;
  let sampleError = '';

  const priorityPrefix =
    priority === 'urgent' ? 'Urgent: ' : priority === 'important' ? 'Important: ' : '';
  const smsBody = `TaskFlow ${priorityPrefix}${title} — ${message.slice(0, 260)}${
    message.length > 260 ? '…' : ''
  } Open: ${appUrl}`.slice(0, 1000);

  const BATCH_SIZE = 5;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const chunk = recipients.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map(async (r) => {
        if (channels.has('email') && sg.configured && r.email) {
          const er = await sendAnnouncementViaSendGrid({
            to: r.email,
            recipientName: r.name,
            title,
            body: message,
            priority,
            departmentLabel,
            appUrl,
            replyTo: req.user?.email,
          });
          if (er.status === 'sent') emailSent += 1;
          else {
            emailFailed += 1;
            if (!sampleError && er.message) sampleError = er.message;
          }
        }
        if (channels.has('sms') && tw.configured && r.phone) {
          const sr = await sendViaTwilio({
            to: r.phone,
            ticketCode: 'NOTICE',
            ticketTitle: title,
            deadline: '',
            phaseLabel: '',
            confirmUrl: appUrl,
            isNudge: false,
            nudgeReason: '',
            customBody: smsBody,
          });
          if (sr.status === 'sent') smsSent += 1;
          else {
            smsFailed += 1;
            if (!sampleError && sr.message) sampleError = sr.message;
          }
        }
      })
    );
  }

  res.json({
    totalRecipients: recipients.length,
    emailConfigured: sg.configured,
    smsConfigured: tw.configured,
    emailSent,
    emailFailed,
    smsSent,
    smsFailed,
    sampleError,
  });
});

// Unknown API routes return clean JSON 404
app.use('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Serve frontend (Vite dev middleware in dev, static dist in prod)
async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const sg = getSendGridConfig();
    const tw = getTwilioConfig();
    console.log(
      `TaskFlow server listening on http://localhost:${PORT} (SendGrid: ${
        sg.configured ? 'ready' : 'unconfigured'
      }, Twilio: ${tw.configured ? 'ready' : 'unconfigured'})`
    );
  });
}

void startServer();
