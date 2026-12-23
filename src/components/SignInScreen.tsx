import { CheckCircle2, Mail, MessageSquare, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function SignInScreen({ hasConfirmToken }: { hasConfirmToken: boolean }) {
  const { signIn, authError } = useAuth();

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-4xl grid md:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Left editorial summary */}
        <div className="md:col-span-7 p-6 sm:p-8 md:p-10 flex flex-col justify-between bg-white border-b md:border-b-0 md:border-r border-slate-200">
          <div>
            <div className="font-[Plus_Jakarta_Sans] text-lg font-bold tracking-tight text-slate-900">
              TaskFlow
            </div>
            <h1 className="mt-6 sm:mt-8 text-2xl sm:text-3xl md:text-[34px] font-semibold leading-tight tracking-tight text-slate-900">
              Structured tickets, live confirmations, and phased handoffs.
            </h1>
            <p className="mt-3 sm:mt-4 text-sm text-slate-600 leading-relaxed max-w-md">
              Assign work with clear instructions and deadlines, send Gmail and SMS reminders with two-step confirmation links, and advance multi-phase goals automatically.
            </p>
          </div>

          <div className="mt-7 sm:mt-10 pt-5 sm:pt-6 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-slate-600">
            <div className="flex items-start gap-2">
              <Mail className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-slate-900">Email &amp; SMS</div>
                <div className="mt-0.5">Two-button receipt and review alerts.</div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-slate-900">Auto-Advance</div>
                <div className="mt-0.5">Move teams from phase 1.1 through 1.5.</div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-slate-900">Role Access</div>
                <div className="mt-0.5">Separate Manager and Staff permissions.</div>
              </div>
            </div>
          </div>
        </div>

        {/* Right sign-in panel */}
        <div className="md:col-span-5 p-8 md:p-10 bg-slate-50/70 flex flex-col justify-center">
          <div className="space-y-2 mb-6">
            <h2 className="text-lg font-semibold text-slate-900">
              {hasConfirmToken ? 'Sign in to confirm task' : 'Sign in to your workspace'}
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              {hasConfirmToken
                ? 'Verify your account to confirm receipt, start live tracking, or submit this ticket for review.'
                : 'Use your Google account to access tickets, reminders, goals, and send ticket emails via Gmail with your permission.'}
            </p>
          </div>

          {authError ? (
            <div className="mb-4 px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 leading-relaxed">
              {authError}
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => void signIn()}
            className="w-full inline-flex items-center justify-center gap-3 px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-sm font-medium rounded-lg transition-colors shadow-xs"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            <span>Sign in with Google</span>
          </button>

          <div className="mt-6 pt-5 border-t border-slate-200 flex items-center gap-2 text-xs text-slate-500">
            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            <span>Assign · Confirm · Track · Confirm · Review</span>
          </div>
        </div>
      </div>
    </div>
  );
}
