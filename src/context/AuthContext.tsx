import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string | null;
  photoUrl?: string | null;
}

export interface BusinessProfile {
  id: number;
  ownerUid: string;
  name: string;
  category: string;
  location: string;
  currency: string;
  salesChannels: string[];
  objectives: string[];
  pricingStrategy: string;
  minSellingPrice: number;
  maxSellingPrice: number;
  targetProfitMargin: number;
  maxDiscountPct: number;
  minStockLevel: number;
  reorderThreshold: number;
  defaultLeadTimeDays: number;
  safetyStockDays: number;
  isDemo: boolean;
  notificationPrefs?: {
    emailEnabled: boolean;
    emailAddress: string;
    lowStock: boolean;
    lowMargin: boolean;
    demandShifts: boolean;
    competitorChanges: boolean;
    modelDrift: boolean;
  };
  externalWebhookUrl?: string | null;
}

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  businesses: BusinessProfile[];
  activeBusiness: BusinessProfile | null;
  loading: boolean;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  setActiveBusinessId: (id: number) => void;
  refreshAccount: (overrideToken?: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  logout: () => Promise<void>;
  apiFetch: <T = any>(path: string, init?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [businesses, setBusinesses] = useState<BusinessProfile[]>([]);
  const [activeBusinessId, setActiveBusinessIdState] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const stored = window.localStorage.getItem('marginlens_theme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch {
      // ignore storage unavailability
    }
    return 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem('marginlens_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const apiFetch = useCallback(
    async <T = any,>(path: string, init: RequestInit = {}, overrideToken?: string): Promise<T> => {
      const activeToken = overrideToken ?? token;
      const headers = new Headers(init.headers);
      if (activeToken) {
        headers.set('Authorization', `Bearer ${activeToken}`);
      }
      if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
        headers.set('Content-Type', 'application/json');
      }
      const resp = await fetch(path, { ...init, headers });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `Request failed with status ${resp.status}`);
      }
      return data as T;
    },
    [token],
  );

  const refreshAccount = useCallback(
    async (overrideToken?: string) => {
      const t = overrideToken ?? token;
      if (!t) return;
      const data = await apiFetch<{ user: UserProfile; businesses: BusinessProfile[] }>(
        '/api/auth/me',
        {},
        t,
      );
      setUser(data.user);
      setBusinesses(data.businesses);
      if (data.businesses.length > 0) {
        setActiveBusinessIdState((prev) =>
          prev && data.businesses.some((b) => b.id === prev) ? prev : data.businesses[0].id,
        );
      } else {
        setActiveBusinessIdState(null);
      }
    },
    [apiFetch, token],
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          const idToken = await fbUser.getIdToken();
          setToken(idToken);
          await refreshAccount(idToken);
        } catch (err) {
          console.error('Firebase session sync error:', err);
        } finally {
          setLoading(false);
        }
      } else {
        setLoading(false);
      }
    });
    return () => unsub();
  }, [refreshAccount]);

  const signInWithGoogle = useCallback(async () => {
    const cred = await signInWithPopup(auth, googleAuthProvider);
    const idToken = await cred.user.getIdToken();
    setToken(idToken);
    await refreshAccount(idToken);
  }, [refreshAccount]);

  const loginWithEmail = useCallback(
    async (email: string, password: string) => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      setToken(data.token);
      await refreshAccount(data.token);
    },
    [refreshAccount],
  );

  const registerWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, displayName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');
      setToken(data.token);
      await refreshAccount(data.token);
    },
    [refreshAccount],
  );

  const logout = useCallback(async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore if local session
    }
    setToken(null);
    setUser(null);
    setBusinesses([]);
    setActiveBusinessIdState(null);
  }, []);

  const activeBusiness =
    businesses.find((b) => b.id === activeBusinessId) || businesses[0] || null;

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        businesses,
        activeBusiness,
        loading,
        theme,
        toggleTheme,
        setActiveBusinessId: setActiveBusinessIdState,
        refreshAccount,
        signInWithGoogle,
        loginWithEmail,
        registerWithEmail,
        logout,
        apiFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
