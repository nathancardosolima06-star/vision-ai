import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, setUnauthorizedHandler, tokenStore } from '../lib/api';

export type Wallet = {
  unlimited: boolean;
  special?: boolean;
  daily: number;
  monthly: number;
  available: number;
  totalAvailable?: number;
  dailyCredits?: number;
  monthlyCredits?: number;
  planId: string;
  planName: string;
  planLimits?: any;
  subscription?: any;
};

export type User = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
  planId: string;
  planName: string;
  isSpecial: boolean;
  isAdmin: boolean;
  limits: {
    maxResolution: string;
    maxDurationSec: number;
    maxUploadDurationSec: number;
    creditsPer5s: number;
    unlimitedCredits: boolean;
  };
};

type AuthCtx = {
  user: User | null;
  wallet: Wallet | null;
  settings: any | null;
  config: any | null;
  plans: any[];
  loading: boolean;
  sessionExpired: boolean;
  clearSessionExpired: () => void;
  signIn: (token: string) => Promise<void>;
  signOut: () => void;
  refresh: () => Promise<void>;
  refreshWallet: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  updateSettingsLocal: (s: any) => void;
  setUserLocal: (u: User) => void;
  setWalletLocal: (w: Wallet) => void;
};

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [settings, setSettings] = useState<any | null>(null);
  const [config, setConfig] = useState<any | null>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const refreshConfig = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([
        api('/config', { auth: false }),
        api('/plans', { auth: false }).catch(() => ({ plans: [] })),
      ]);
      if (!mounted.current) return;
      setConfig(c);
      setPlans(p.plans || []);
    } catch { /* mantém configuração anterior */ }
  }, []);

  const refreshWallet = useCallback(async () => {
    if (!tokenStore.get()) return;
    try {
      const r = await api<{ wallet: Wallet }>('/wallet');
      if (mounted.current) setWallet(r.wallet);
    } catch { /* 401 já tratado pelo handler global */ }
  }, []);

  const loadMe = useCallback(async () => {
    const r = await api<{ user: User; wallet: Wallet; settings: any }>('/auth/me');
    if (!mounted.current) return;
    setUser(r.user);
    setWallet(r.wallet);
    setSettings(r.settings);
  }, []);

  const refresh = useCallback(async () => {
    await refreshConfig();
    if (tokenStore.get()) {
      try {
        await loadMe();
      } catch {
        tokenStore.clear();
        if (mounted.current) { setUser(null); setWallet(null); setSettings(null); }
      }
    } else {
      setUser(null); setWallet(null); setSettings(null);
    }
  }, [loadMe, refreshConfig]);

  useEffect(() => {
    (async () => {
      await refresh();
      if (mounted.current) setLoading(false);
    })();
    setUnauthorizedHandler(() => {
      tokenStore.clear();
      setUser(null); setWallet(null); setSettings(null);
      setSessionExpired(true);
    });
  }, [refresh]);

  const signIn = useCallback(async (token: string) => {
    tokenStore.set(token);
    setSessionExpired(false);
    await loadMe();
    await refreshConfig();
  }, [loadMe, refreshConfig]);

  const signOut = useCallback(() => {
    tokenStore.clear();
    setUser(null); setWallet(null); setSettings(null);
    api('/auth/logout', { method: 'POST' }).catch(() => {});
  }, []);

  const value = useMemo<AuthCtx>(() => ({
    user, wallet, settings, config, plans, loading, sessionExpired,
    clearSessionExpired: () => setSessionExpired(false),
    signIn, signOut, refresh, refreshWallet, refreshConfig,
    updateSettingsLocal: (s: any) => setSettings(s),
    setUserLocal: (u: User) => setUser(u),
    setWalletLocal: (w: Wallet) => setWallet(w),
  }), [user, wallet, settings, config, plans, loading, sessionExpired, signIn, signOut, refresh, refreshWallet, refreshConfig]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth precisa estar dentro de AuthProvider');
  return ctx;
}
