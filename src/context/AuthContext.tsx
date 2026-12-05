import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import type { ProviderProfile, UserProfile } from '../types.ts';

export interface RegisterPayload {
  role: 'seeker' | 'provider';
  fullName: string;
  email: string;
  password: string;
  city: string;
  area: string;
  phone?: string;
  primaryProfession?: string;
  yearsExperience?: number;
  skillsList?: string;
  bio?: string;
}

export interface GoogleOnboardingPayload {
  role: 'seeker' | 'provider';
  fullName: string;
  city: string;
  area: string;
  phone?: string;
  primaryProfession?: string;
  yearsExperience?: number;
  skillsList?: string;
  bio?: string;
}

interface AuthContextValue {
  profile: UserProfile | null;
  provider: ProviderProfile | null;
  loading: boolean;
  pendingGoogleUser: { idToken: string; email: string; suggestedName: string } | null;
  refreshProfile: () => Promise<UserProfile | null>;
  loginWithEmail: (email: string, password: string) => Promise<UserProfile>;
  registerWithEmail: (payload: RegisterPayload) => Promise<UserProfile>;
  signInWithGoogle: () => Promise<{ needsOnboarding: boolean; profile?: UserProfile }>;
  completeGoogleOnboarding: (payload: GoogleOnboardingPayload) => Promise<UserProfile>;
  clearPendingGoogleUser: () => void;
  setAuthenticatedSession: (profile: UserProfile, token?: string) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [provider, setProvider] = useState<ProviderProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingGoogleUser, setPendingGoogleUser] = useState<{
    idToken: string;
    email: string;
    suggestedName: string;
  } | null>(null);

  const refreshProfile = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const res = await apiRequest<{ profile: UserProfile | null; provider: ProviderProfile | null }>(
        '/api/auth/me'
      );
      setProfile(res.profile ?? null);
      setProvider(res.provider ?? null);
      return res.profile ?? null;
    } catch {
      setProfile(null);
      setProvider(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let settled = false;
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          const idToken = await fbUser.getIdToken();
          setAuthToken(idToken);
        } catch {
          // ignore
        }
      }
      await refreshProfile();
      if (!settled) {
        settled = true;
        setLoading(false);
      }
    });
    return () => unsubscribe();
  }, [refreshProfile]);

  const setAuthenticatedSession = useCallback((userProfile: UserProfile, token?: string) => {
    if (token) setAuthToken(token);
    setProfile(userProfile);
  }, []);

  const loginWithEmail = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const res = await apiRequest<{ profile: UserProfile; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      await signOut(auth).catch(() => {});
      setAuthToken(res.token);
      setProfile(res.profile);
      await refreshProfile();
      return res.profile;
    },
    [refreshProfile]
  );

  const registerWithEmail = useCallback(
    async (payload: RegisterPayload): Promise<UserProfile> => {
      const res = await apiRequest<{ profile: UserProfile; token: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await signOut(auth).catch(() => {});
      setAuthToken(res.token);
      setProfile(res.profile);
      await refreshProfile();
      return res.profile;
    },
    [refreshProfile]
  );

  const signInWithGoogle = useCallback(async () => {
    const cred = await signInWithPopup(auth, googleAuthProvider);
    const idToken = await cred.user.getIdToken();
    setAuthToken(idToken);

    const res = await apiRequest<{
      needsOnboarding: boolean;
      profile?: UserProfile;
      token?: string;
      email?: string;
      suggestedName?: string;
    }>('/api/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });

    if (res.needsOnboarding) {
      setPendingGoogleUser({
        idToken,
        email: res.email || cred.user.email || '',
        suggestedName: res.suggestedName || cred.user.displayName || '',
      });
      return { needsOnboarding: true };
    }

    if (res.profile) {
      if (res.token) setAuthToken(res.token);
      setProfile(res.profile);
      await refreshProfile();
      return { needsOnboarding: false, profile: res.profile };
    }

    throw new Error('تعذر استكمال تسجيل الدخول عبر Google');
  }, [refreshProfile]);

  const completeGoogleOnboarding = useCallback(
    async (payload: GoogleOnboardingPayload): Promise<UserProfile> => {
      if (!pendingGoogleUser) {
        throw new Error('لا توجد جلسة Google معلقة');
      }
      const res = await apiRequest<{
        needsOnboarding: boolean;
        profile: UserProfile;
        token?: string;
      }>('/api/auth/firebase', {
        method: 'POST',
        body: JSON.stringify({
          idToken: pendingGoogleUser.idToken,
          onboarding: payload,
        }),
      });
      if (res.token) setAuthToken(res.token);
      setPendingGoogleUser(null);
      setProfile(res.profile);
      await refreshProfile();
      return res.profile;
    },
    [pendingGoogleUser, refreshProfile]
  );

  const clearPendingGoogleUser = useCallback(() => {
    setPendingGoogleUser(null);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setAuthToken(null);
    setProfile(null);
    setProvider(null);
    setPendingGoogleUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        profile,
        provider,
        loading,
        pendingGoogleUser,
        refreshProfile,
        loginWithEmail,
        registerWithEmail,
        signInWithGoogle,
        completeGoogleOnboarding,
        clearPendingGoogleUser,
        setAuthenticatedSession,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
