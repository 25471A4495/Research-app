import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { useQueryClient } from '@tanstack/react-query';
import { auth, logOut, signInWithGoogle } from '../lib/firebase.ts';
import { testFirestoreConnection } from '../lib/firestore.ts';
import { apiClient } from '../services/api.ts';
import { useTheme, type ThemeMode } from './ThemeContext.tsx';
import type { UserAccount, UserProfile } from '../types/research.ts';

interface AuthContextValue {
  firebaseUser: User | null;
  account: UserAccount | null;
  profile: UserProfile | null;
  loading: boolean;
  profileError: string | null;
  signIn: () => Promise<void>;
  signOutUser: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { setTheme } = useTheme();
  const lastUidRef = useRef<string | null>(null);
  const syncedThemeUidRef = useRef<string | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadBackendProfile = useCallback(
    async (syncTheme = false) => {
      try {
        const { data } = await apiClient.get<{ user: UserAccount; profile: UserProfile | null }>(
          '/me'
        );
        setAccount(data.user);
        setProfile(data.profile);
        setProfileError(null);
        if (syncTheme && isThemeMode(data.profile?.themePreference)) {
          setTheme(data.profile.themePreference);
        }
      } catch (error) {
        console.error('Failed to load backend profile:', error);
        setProfileError(
          error instanceof Error
            ? error.message
            : 'Unable to sync your profile with the database. Please retry.'
        );
      }
    },
    [setTheme]
  );

  useEffect(() => {
    void testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (user) => {
      const nextUid = user?.uid ?? null;
      if (lastUidRef.current !== nextUid) {
        queryClient.clear();
        lastUidRef.current = nextUid;
        syncedThemeUidRef.current = null;
      }

      setFirebaseUser(user);
      if (user) {
        const shouldSyncTheme = syncedThemeUidRef.current !== user.uid;
        if (shouldSyncTheme) syncedThemeUidRef.current = user.uid;
        await loadBackendProfile(shouldSyncTheme);
      } else {
        setAccount(null);
        setProfile(null);
        setProfileError(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [queryClient, loadBackendProfile]);

  const signIn = async () => {
    await signInWithGoogle();
  };

  const signOutUser = async () => {
    await logOut();
    queryClient.clear();
    lastUidRef.current = null;
    syncedThemeUidRef.current = null;
    setAccount(null);
    setProfile(null);
    setProfileError(null);
  };

  const refreshProfile = useCallback(async () => {
    await loadBackendProfile(true);
  }, [loadBackendProfile]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        account,
        profile,
        loading,
        profileError,
        signIn,
        signOutUser,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
