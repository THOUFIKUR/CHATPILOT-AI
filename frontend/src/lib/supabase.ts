import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://bxtqwqarxddrnkshwezg.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_sNGNyPCqbfKu5Tum52iaUA_K5J9ODd_";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  }
});

export interface ChatPilotUser {
  id: string;
  email: string;
  name: string;
}

const PRESERVED_LOCAL_STORAGE_KEYS = new Set([
  'chatpilot_device_id',
  'chatpilot_theme_mode',
  'chatpilot_accent_color',
]);

const EXPLICIT_USER_LOCAL_STORAGE_KEYS = [
  'chatpilot_access_token',
  'chatpilot_refresh_token',
  'chatpilot_user',
  'chatpilot_global_auto_reply',
  'chatpilot_companion_token',
];

export function setPendingReturnTo(url: string): void {
  if (!url || !url.startsWith('chatpilot://')) return;
  try {
    sessionStorage.setItem('chatpilot_return_to', url);
    sessionStorage.setItem('chatpilot_relay_active', '1');
    localStorage.setItem('chatpilot_return_to', url);
    localStorage.setItem('chatpilot_return_to_ts', String(Date.now()));
  } catch {}
}

export function isRelaySessionActive(): boolean {
  try {
    if (sessionStorage.getItem('chatpilot_relay_active') === '1') return true;
  } catch {}
  return Boolean(getPendingReturnTo());
}

export function getPendingReturnTo(): string | null {
  try {
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('return_to');
      if (param && param.startsWith('chatpilot://')) {
        setPendingReturnTo(param);
        return param;
      }
    }
    const ss = sessionStorage.getItem('chatpilot_return_to');
    if (ss && ss.startsWith('chatpilot://')) return ss;
    const ls = localStorage.getItem('chatpilot_return_to');
    const ts = Number(localStorage.getItem('chatpilot_return_to_ts') || '0');
    if (ls && ls.startsWith('chatpilot://') && Date.now() - ts < 10 * 60 * 1000) {
      return ls;
    }
  } catch {}
  return null;
}

export function clearPendingReturnTo(): void {
  try {
    sessionStorage.removeItem('chatpilot_return_to');
    localStorage.removeItem('chatpilot_return_to');
    localStorage.removeItem('chatpilot_return_to_ts');
  } catch {}
}

export function formatSupabaseUser(user: any): ChatPilotUser {
  const email = user?.email || '';
  const name =
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    (email ? email.split('@')[0] : '') ||
    'User';
  return {
    id: user?.id || '',
    email,
    name,
  };
}

export function getUserInitials(user?: { name?: string; email?: string } | null): string {
  const raw = (user?.name || user?.email?.split('@')[0] || '').trim();
  if (!raw) return 'U';
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return raw.substring(0, 2).toUpperCase();
}

export function setAndroidCompanionCredentials(
  deviceId: string,
  companionToken?: string | null,
  ownerName?: string | null
): void {
  if (!deviceId || !companionToken) return;
  try {
    const bridge = (window as any).AndroidApp;
    if (bridge && typeof bridge.setCompanionCredentials === 'function') {
      if (ownerName && ownerName.trim()) {
        try {
          bridge.setCompanionCredentials(deviceId, companionToken, ownerName.trim());
          return;
        } catch {
          // Fallback to 2-arg signature if 3-arg overload is unavailable
        }
      }
      bridge.setCompanionCredentials(deviceId, companionToken);
    }
  } catch (e) {
    console.warn('[Auth] AndroidApp.setCompanionCredentials note:', e);
  }
}

export function clearAndroidCompanionCredentials(): void {
  try {
    const bridge = (window as any).AndroidApp;
    if (bridge && typeof bridge.clearCompanionCredentials === 'function') {
      bridge.clearCompanionCredentials();
    }
  } catch (e) {
    console.warn('[Auth] AndroidApp.clearCompanionCredentials note:', e);
  }
}

/**
 * Clears all user-specific cached auth and UI state across storage and native bridge
 * while preserving device identifier and global theme preferences.
 */
export function clearUserSessionState(options?: {
  clearAndroid?: boolean;
  preserveReturnTo?: boolean;
}): void {
  try {
    for (const key of EXPLICIT_USER_LOCAL_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || PRESERVED_LOCAL_STORAGE_KEYS.has(key)) continue;
      if (options?.preserveReturnTo && (key === 'chatpilot_return_to' || key === 'chatpilot_return_to_ts')) {
        continue;
      }
      if (key.startsWith('sb-') || key.startsWith('chatpilot_')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch (e) {
    console.warn('[Auth] Failed clearing localStorage:', e);
  }

  try {
    const returnTo = options?.preserveReturnTo ? sessionStorage.getItem('chatpilot_return_to') : null;
    sessionStorage.clear();
    if (returnTo) {
      sessionStorage.setItem('chatpilot_return_to', returnTo);
    }
  } catch (e) {
    console.warn('[Auth] Failed clearing sessionStorage:', e);
  }

  if (options?.clearAndroid !== false) {
    clearAndroidCompanionCredentials();
  }
}

/**
 * Resolves a valid Bearer access token from the active Supabase session,
 * refreshing automatically if expired or within 60s of expiry.
 */
export async function getFreshAccessToken(): Promise<string | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      const expiresAtMs = (session.expires_at ?? 0) * 1000;
      if (expiresAtMs > 0 && expiresAtMs - Date.now() < 60_000) {
        const { data: refreshed, error } = await supabase.auth.refreshSession();
        if (!error && refreshed?.session?.access_token) {
          localStorage.setItem('chatpilot_access_token', refreshed.session.access_token);
          if (refreshed.session.refresh_token) {
            localStorage.setItem('chatpilot_refresh_token', refreshed.session.refresh_token);
          }
          return refreshed.session.access_token;
        }
      }
      if (session.access_token) {
        if (localStorage.getItem('chatpilot_access_token') !== session.access_token) {
          localStorage.setItem('chatpilot_access_token', session.access_token);
        }
        return session.access_token;
      }
    }
  } catch (e) {
    console.warn('[Auth] Session token retrieval note:', e);
  }

  return localStorage.getItem('chatpilot_access_token') || null;
}

export function getDeviceIdentifier(): { id: string; name: string; type: string } {
  let id = localStorage.getItem('chatpilot_device_id');
  if (!id) {
    id = 'dev-' + Math.random().toString(36).substring(2, 10) + '-' + Date.now();
    localStorage.setItem('chatpilot_device_id', id);
  }
  const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  const name = isAndroid ? 'Android Companion' : 'Windows Workstation';
  const type = isAndroid ? 'android' : 'windows';
  return { id, name, type };
}


