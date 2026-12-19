import { useState } from 'react';
import { AlertCircle, Mail, Send } from 'lucide-react';
import { Modal } from './Modal';
import { useAuth } from '../context/AuthContext';
import {
  buildDefaultEmailSubject,
  buildDefaultEmailText,
  GmailAuthError,
  sendTicketEmailViaGmail,
  type EmailDraftPayload,
} from '../lib/gmailService';

interface SendEmailModalProps {
  draft: EmailDraftPayload;
  actorUid: string;
  actorName: string;
  onClose: () => void;
  onSent: (recipientEmail: string) => void;
}

export function SendEmailModal({
  draft,
  actorUid,
  actorName,
  onClose,
  onSent,
}: SendEmailModalProps) {
  const { gmailConnected, connectGmail, clearGmailToken } = useAuth();
  const [recipientEmail, setRecipientEmail] = useState(draft.recipientEmail);
  const [subject, setSubject] = useState(() => buildDefaultEmailSubject(draft));
  const [bodyText, setBodyText] = useState(() => buildDefaultEmailText(draft));
  const [connecting, setConnecting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      const token = await connectGmail();
      if (!token) {
        setError('Could not obtain Gmail send access. Please allow pop-ups and try again.');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gmail connection was cancelled. Please try again.'
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = recipientEmail.trim();
    if (!cleaned || !cleaned.includes('@')) {
      setError('Please enter a valid recipient email address.');
      return;
    }

    setSending(true);
    try {
      let token: string | null = null;
      if (!gmailConnected) {
        token = await connectGmail();
        if (!token) {
          setError('Connect Gmail to send this email from your account.');
          setSending(false);
          return;
        }
      }
      await sendTicketEmailViaGmail({
        draft: {
          ...draft,
          recipientEmail: cleaned,
          subject,
          bodyText,
        },
        actorUid,
        actorName,
        accessToken: token,
      });
      onSent(cleaned);
    } catch (err) {
      if (err instanceof GmailAuthError) {
        clearGmailToken();
      }
      setError(err instanceof Error ? err.message : 'Unable to send email via Gmail.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      title="Send Email via Gmail"
      subtitle={`Confirm before sending this message from your Gmail account to ${draft.recipientName}.`}
      onClose={onClose}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={(e) => void handleSend(e)} className="space-y-4">
        {!gmailConnected ? (
          <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-700 leading-relaxed">
              Connect your Gmail account for this session to deliver real emails with confirmation buttons.
            </div>
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnect()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Mail className="w-3.5 h-3.5" />
              {connecting ? 'Connecting...' : 'Connect Gmail'}
            </button>
          </div>
        ) : null}

        {error ? (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-700">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        ) : null}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">To (Gmail address)</label>
          <input
            type="email"
            required
            value={recipientEmail}
            onChange={(e) => setRecipientEmail(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Subject</label>
          <input
            type="text"
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Message preview (HTML email includes both confirmation buttons)
          </label>
          <textarea
            rows={7}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            className="w-full px-3 py-2 text-xs font-mono leading-relaxed border border-slate-300 rounded-lg"
          />
        </div>

        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={sending}
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Skip for now
          </button>
          <button
            type="submit"
            disabled={sending || connecting}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
          >
            <Send className="w-3.5 h-3.5" />
            {sending ? 'Sending...' : gmailConnected ? 'Send Email via Gmail' : 'Connect & Send Email'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
