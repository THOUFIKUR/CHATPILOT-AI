import { supabase, formatSupabaseUser } from './supabase';

export interface AuthTokens {
  accessToken?: string;
  refreshToken?: string;
  user?: any;
  code?: string;
  type?: string;
  error?: string;
}

const DEFAULT_AUTH_WEB_URL = 'https://chatpilot-ai-gamma.vercel.app';

/**
 * Checks whether the application is running in a native wrapper (Android / Tauri).
 */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as any;
  if (win.AndroidApp || win.__TAURI_INTERNALS__ || win.__TAURI__) return true;
  // Also check URL flag ?mode=native or ?source=app
  if (typeof window.location !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'native') return true;
  }
  return false;
}

/**
 * Resolves the URL of the hosted authentication website.
 * Never returns http://localhost:5173 in production native builds;
 * defaults to https://chatpilot-ai-gamma.vercel.app unless VITE_AUTH_WEB_URL is set.
 */
export function getAuthWebUrl(): string {
  // 1. Explicitly configured web auth URL in environment
  if (import.meta.env.VITE_AUTH_WEB_URL) {
    return import.meta.env.VITE_AUTH_WEB_URL;
  }

  // 2. If running on a web origin (not inside a native WebView / Tauri / file://)
  if (
    typeof window !== 'undefined' &&
    window.location &&
    !isNativeApp() &&
    (window.location.protocol === 'https:' || window.location.protocol === 'http:')
  ) {
    return window.location.origin;
  }

  // 3. Default production web auth relay URL for native builds
  return DEFAULT_AUTH_WEB_URL;
}

/**
 * Launches the device's default system browser (Chrome, Edge, etc.)
 * navigating to the hosted ChatPilot AI authentication page.
 */
export function openAuthInSystemBrowser(
  hostedAuthUrl?: string,
  provider?: 'google' | 'github'
): void {
  const baseUrl = hostedAuthUrl || getAuthWebUrl();
  const sep = baseUrl.includes('?') ? '&' : '?';
  const providerParam = provider ? `&provider=${encodeURIComponent(provider)}` : '';
  const targetUrl = `${baseUrl}${sep}return_to=chatpilot://auth&source=app${providerParam}`;

  console.log('[AuthBrowser] Opening system browser to:', targetUrl);

  const win = window as any;

  // 1. Native Android JavascriptInterface (forces launch into system browser Intent)
  if (win.AndroidApp?.openBrowser) {
    try {
      win.AndroidApp.openBrowser(targetUrl);
      return;
    } catch (e) {
      console.error('[AuthBrowser] AndroidApp.openBrowser error:', e);
    }
  }

  // 2. Standard browser window.open
  try {
    const opened = window.open(targetUrl, '_blank');
    if (!opened) {
      window.location.href = targetUrl;
    }
  } catch (e) {
    window.location.href = targetUrl;
  }
}

/**
 * Parses deep link callback URLs (chatpilot://auth#... or chatpilot://auth?...)
 */
export function parseAuthCallbackUrl(url: string): AuthTokens {
  try {
    const hashIndex = url.indexOf('#');
    const queryIndex = url.indexOf('?');

    const queryStr =
      queryIndex !== -1
        ? url.substring(queryIndex + 1, hashIndex !== -1 && hashIndex > queryIndex ? hashIndex : undefined)
        : '';
    const hashStr = hashIndex !== -1 ? url.substring(hashIndex + 1) : '';

    const queryParams = new URLSearchParams(queryStr);
    const hashParams = new URLSearchParams(hashStr);
    const getParam = (key: string): string | undefined =>
      hashParams.get(key) || queryParams.get(key) || undefined;

    const accessToken = getParam('access_token') || getParam('token');
    const refreshToken = getParam('refresh_token');
    const code = getParam('code');
    const type = getParam('type');
    const error = getParam('error_description') || getParam('error');

    let user: any = undefined;
    const userStr = getParam('user');
    if (userStr) {
      try {
        user = JSON.parse(decodeURIComponent(userStr));
      } catch {}
    }

    return { accessToken, refreshToken, user, code, type, error };
  } catch (e: any) {
    return { error: e.message || 'Invalid callback URL' };
  }
}

function dispatchAuthError(error: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chatpilot:auth_error', { detail: { error } }));
  }
}

function dispatchAuthRecovery(accessToken: string, refreshToken?: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('chatpilot:auth_recovery', {
        detail: { accessToken, refreshToken, token: accessToken, type: 'recovery' },
      })
    );
  }
}

/**
 * Restores session from parsed callback tokens or PKCE code.
 */
export async function exchangeAndRestoreSession(
  urlOrTokens: string | AuthTokens,
  onAuthenticated: (user: any) => void
): Promise<boolean> {
  const tokens = typeof urlOrTokens === 'string' ? parseAuthCallbackUrl(urlOrTokens) : urlOrTokens;

  if (tokens.error) {
    console.error('[AuthBrowser] Callback error:', tokens.error);
    dispatchAuthError(tokens.error);
    return false;
  }

  try {
    // Recovery flow (chatpilot://auth#type=recovery&access_token=... or ?code=...&type=recovery)
    if (tokens.type === 'recovery') {
      if (tokens.accessToken) {
        if (tokens.refreshToken) {
          try {
            await supabase.auth.setSession({
              access_token: tokens.accessToken,
              refresh_token: tokens.refreshToken,
            });
          } catch (e) {
            console.warn('[AuthBrowser] Recovery setSession note:', e);
          }
        }
        dispatchAuthRecovery(tokens.accessToken, tokens.refreshToken);
        return true;
      }

      if (tokens.code) {
        const { data, error } = await supabase.auth.exchangeCodeForSession(tokens.code);
        if (error) {
          console.error('[AuthBrowser] Recovery PKCE exchange error:', error);
          dispatchAuthError(error.message || 'Password recovery link is invalid or expired.');
          return false;
        }
        if (data?.session?.access_token) {
          dispatchAuthRecovery(data.session.access_token, data.session.refresh_token);
          return true;
        }
        dispatchAuthError('Password recovery link is invalid or expired.');
        return false;
      }
    }

    // A: Implicit token payload
    if (tokens.accessToken) {
      const { data, error } = await supabase.auth.setSession({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken || '',
      });

      if (error) {
        console.error('[AuthBrowser] Supabase setSession error:', error);
      }

      // Fetch user details
      const userRes = await supabase.auth.getUser();
      const user = userRes.data?.user || tokens.user;

      if (user) {
        const formattedUser = formatSupabaseUser(user);

        const activeAccessToken = data?.session?.access_token || tokens.accessToken;
        const activeRefreshToken = data?.session?.refresh_token || tokens.refreshToken;
        localStorage.setItem('chatpilot_access_token', activeAccessToken);
        if (activeRefreshToken) {
          localStorage.setItem('chatpilot_refresh_token', activeRefreshToken);
        }
        localStorage.setItem('chatpilot_user', JSON.stringify(formattedUser));

        onAuthenticated(formattedUser);
        return true;
      }

      dispatchAuthError(error?.message || 'Session expired or invalid. Please sign in again.');
      return false;
    }

    // B: PKCE authorization code exchange
    if (tokens.code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(tokens.code);
      if (error) {
        console.error('[AuthBrowser] PKCE exchangeCodeForSession error:', error);
        dispatchAuthError(error.message || 'Authentication code expired or invalid.');
        return false;
      }

      if (data?.session && data?.user) {
        const formattedUser = formatSupabaseUser(data.user);

        localStorage.setItem('chatpilot_access_token', data.session.access_token);
        if (data.session.refresh_token) {
          localStorage.setItem('chatpilot_refresh_token', data.session.refresh_token);
        }
        localStorage.setItem('chatpilot_user', JSON.stringify(formattedUser));

        onAuthenticated(formattedUser);
        return true;
      }
    }
  } catch (e: any) {
    console.error('[AuthBrowser] Session restoration failed:', e);
    dispatchAuthError(e?.message || 'Session restoration failed.');
  }

  return false;
}

let lastProcessedAuthUrl: string | null = null;
let lastProcessedAuthAt = 0;

/**
 * Initializes deep link listener on native Android / Windows.
 */
export function initDeepLinkListener(onAuthenticated: (user: any) => void): () => void {
  const processAuthUrl = async (rawUrl: string) => {
    const now = Date.now();
    if (lastProcessedAuthUrl === rawUrl && now - lastProcessedAuthAt < 10000) {
      console.log('[AuthBrowser] Skipping duplicate deep link callback:', rawUrl);
      return;
    }
    lastProcessedAuthUrl = rawUrl;
    lastProcessedAuthAt = now;
    await exchangeAndRestoreSession(rawUrl, onAuthenticated);
  };

  const handleCallbackEvent = async (e: any) => {
    const rawUrl = e.detail?.url;
    if (rawUrl) {
      console.log('[AuthBrowser] Received deep link callback:', rawUrl);
      await processAuthUrl(rawUrl);
    }
  };

  window.addEventListener('chatpilot:auth_callback', handleCallbackEvent);

  // Check on cold start if Android passed a pending intent
  const win = window as any;
  if (win.AndroidApp?.getPendingAuthUrl) {
    try {
      const pending = win.AndroidApp.getPendingAuthUrl();
      if (pending && pending.startsWith('chatpilot://auth')) {
        console.log('[AuthBrowser] Processing cold-start pending auth URL:', pending);
        processAuthUrl(pending);
      }
    } catch (e) {
      console.warn('[AuthBrowser] Cold start check note:', e);
    }
  }

  // Also check window.location for hash/query tokens or errors if opened via web redirect (not bouncing to native)
  if (typeof window !== 'undefined' && window.location) {
    const hash = window.location.hash;
    const search = window.location.search;
    const searchParams = new URLSearchParams(search);
    const returnTo = searchParams.get('return_to') || sessionStorage.getItem('chatpilot_return_to');
    const isBouncing = Boolean(returnTo && returnTo.startsWith('chatpilot://'));

    if (
      !isBouncing &&
      (hash.includes('access_token=') ||
        search.includes('code=') ||
        hash.includes('error=') ||
        search.includes('error=') ||
        hash.includes('type=recovery') ||
        search.includes('type=recovery'))
    ) {
      const fullUrl = window.location.href;
      exchangeAndRestoreSession(fullUrl, onAuthenticated);
    }
  }

  return () => {
    window.removeEventListener('chatpilot:auth_callback', handleCallbackEvent);
  };
}
