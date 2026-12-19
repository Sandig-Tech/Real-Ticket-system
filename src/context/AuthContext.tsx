import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  auth,
  getGmailAccessToken,
  gmailProvider,
  googleProvider,
  setGmailAccessToken,
} from '../lib/firebase';
import { ensureUserProfile } from '../lib/dataService';
import type { PrivateContact, UserProfile } from '../types';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  contact: PrivateContact | null;
  authReady: boolean;
  isManager: boolean;
  authError: string | null;
  autoLinkedEmployeeName: string | null;
  gmailConnected: boolean;
  connectGmail: () => Promise<string | null>;
  clearGmailToken: () => void;
  dismissAutoLinkedBanner: () => void;
  signIn: () => Promise<void>;
  logOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [contact, setContact] = useState<PrivateContact | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [autoLinkedEmployeeName, setAutoLinkedEmployeeName] = useState<string | null>(null);
  const [gmailConnected, setGmailConnected] = useState<boolean>(() => Boolean(getGmailAccessToken()));

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (!nextUser) {
        setGmailAccessToken(null);
        setGmailConnected(false);
        setProfile(null);
        setContact(null);
        setAutoLinkedEmployeeName(null);
        setAuthReady(true);
        return;
      }
      setGmailConnected(Boolean(getGmailAccessToken()));
      try {
        const res = await ensureUserProfile(nextUser);
        setProfile(res.profile);
        setContact(res.contact);
        if (res.autoLinkedEmployeeName) {
          setAutoLinkedEmployeeName(res.autoLinkedEmployeeName);
        }
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to initialize user profile.');
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  const signIn = async () => {
    setAuthError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      if (cred?.accessToken) {
        setGmailAccessToken(cred.accessToken);
        setGmailConnected(true);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in was cancelled or blocked.');
    }
  };

  const connectGmail = async (): Promise<string | null> => {
    setAuthError(null);
    const current = auth.currentUser;
    if (current) {
      if (current.email) {
        gmailProvider.setCustomParameters({ prompt: 'consent', login_hint: current.email });
      }
      const result = await reauthenticateWithPopup(current, gmailProvider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      const token = cred?.accessToken ?? null;
      if (token) {
        setGmailAccessToken(token);
        setGmailConnected(true);
      }
      return token;
    }
    const result = await signInWithPopup(auth, gmailProvider);
    const cred = GoogleAuthProvider.credentialFromResult(result);
    const token = cred?.accessToken ?? null;
    if (token) {
      setGmailAccessToken(token);
      setGmailConnected(true);
    }
    return token;
  };

  const clearGmailToken = () => {
    setGmailAccessToken(null);
    setGmailConnected(false);
  };

  const logOut = async () => {
    setGmailAccessToken(null);
    setGmailConnected(false);
    await signOut(auth);
  };

  const refreshProfile = async () => {
    if (!auth.currentUser) return;
    const res = await ensureUserProfile(auth.currentUser);
    setProfile(res.profile);
    setContact(res.contact);
  };

  const isManager = profile?.role === 'manager';

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        contact,
        authReady,
        isManager,
        authError,
        autoLinkedEmployeeName,
        gmailConnected,
        connectGmail,
        clearGmailToken,
        dismissAutoLinkedBanner: () => setAutoLinkedEmployeeName(null),
        signIn,
        logOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
