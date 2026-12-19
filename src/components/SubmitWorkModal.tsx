import { useState } from 'react';
import { Send } from 'lucide-react';
import { Modal } from './Modal';
import { URL_REGEX } from '../types';

interface SubmitWorkModalProps {
  ticketCode: string;
  ticketTitle: string;
  initialProofUrl?: string;
  initialCompletionNote?: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (proofUrl: string, completionNote: string) => Promise<void>;
}

export function SubmitWorkModal({
  ticketCode,
  ticketTitle,
  initialProofUrl = '',
  initialCompletionNote = '',
  busy,
  onCancel,
  onSubmit,
}: SubmitWorkModalProps) {
  const [proofUrl, setProofUrl] = useState(initialProofUrl);
  const [completionNote, setCompletionNote] = useState(initialCompletionNote);
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = proofUrl.trim();
    if (trimmedUrl && !URL_REGEX.test(trimmedUrl)) {
      setValidationError('Proof-of-work link must start with https:// or http://.');
      return;
    }
    setValidationError(null);
    await onSubmit(trimmedUrl, completionNote.trim());
  };

  return (
    <Modal
      title={`Submit ${ticketCode} for Review`}
      subtitle={ticketTitle}
      onClose={onCancel}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Proof-of-work link (optional)
          </label>
          <input
            type="url"
            value={proofUrl}
            onChange={(e) => {
              setProofUrl(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="https://docs.google.com/... or PR / Figma URL"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
          {validationError ? (
            <p className="mt-1 text-xs text-red-600">{validationError}</p>
          ) : (
            <p className="mt-1 text-xs text-slate-500">
              Share a link to the deliverable so reviewers can verify faster.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Completion note (optional)
          </label>
          <textarea
            rows={4}
            value={completionNote}
            onChange={(e) => setCompletionNote(e.target.value)}
            placeholder="Summarize what was completed, any caveats, or next steps..."
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>

        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-60"
          >
            <Send className="w-3.5 h-3.5" />
            {busy ? 'Submitting...' : 'Confirm Done & Submit'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
