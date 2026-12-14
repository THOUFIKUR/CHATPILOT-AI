import React, { useState, useRef, useEffect } from 'react';
import {
  Lock,
  Mail,
  User,
  Phone,
  Eye,
  EyeOff,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Smartphone,
  Monitor,
  LogOut,
  Sparkles,
  Zap,
  Layers,
  LayoutGrid,
  KeyRound,
  Check,
  Send
} from 'lucide-react';
import { api, API_BASE } from '../lib/api';
import { setWindowsCompanionConfig } from '../lib/windowsCompanion';
import {
  supabase,
  getDeviceIdentifier,
  formatSupabaseUser,
  setAndroidCompanionCredentials,
  setPendingReturnTo,
  getPendingReturnTo,
  clearPendingReturnTo,
  type ChatPilotUser,
} from '../lib/supabase';
import { MobileWelcomeView } from './MobileWelcomeView';
import { getAuthWebUrl, isNativeApp, openAuthInSystemBrowser } from '../lib/authBrowser';
import { identifyUser, sanitizeAuthErrorCode, trackEvent } from '../lib/analytics';
import { DownloadAppButton, DownloadAppModal } from '../components/DownloadAppModal';

interface AuthViewProps {
  onAuthenticated: (user: ChatPilotUser, options?: { alreadyPaired?: boolean }) => void;
  initialRevocationMessage?: string | null;
}

function formatFriendlyAuthError(rawMsg: string): { message: string; isUnverified: boolean } {
  const lower = rawMsg.toLowerCase();
  if (lower.includes('email not confirmed') || lower.includes('unverified') || lower.includes('confirm your email')) {
    return {
      message: 'Your email address is not verified yet. Please check your inbox or resend the verification email.',
      isUnverified: true,
    };
  }
  if (lower.includes('access_denied') || lower.includes('cancel') || lower.includes('user denied')) {
    return {
      message: 'Sign-in was cancelled. You can try again whenever you are ready.',
      isUnverified: false,
    };
  }
  if (lower.includes('expired') || lower.includes('invalid_grant') || lower.includes('otp_expired')) {
    return {
      message: 'Your authentication link or session has expired. Please request a new one.',
      isUnverified: false,
    };
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return {
      message: 'Invalid email or password. Please verify your credentials.',
      isUnverified: false,
    };
  }
  return { message: rawMsg, isUnverified: false };
}

export const AuthView: React.FC<AuthViewProps> = ({
  onAuthenticated,
  initialRevocationMessage
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'link-sent' | 'create-new-password' | 'recovery-success' | 'verify-email'>('login');

  // Fields (never stored in plaintext)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [resendCooldown, setResendCooldown] = useState(0);

  // New Password fields
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState<string | null>(null);

  // States
  const [loading, setLoading] = useState(false);
  const [resendVerificationLoading, setResendVerificationLoading] = useState(false);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [socialLoading, setSocialLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialRevocationMessage || null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const autoOAuthTriggeredRef = useRef(false);

  // Native Mobile Welcome & Browser Auth State
  const [isNative] = useState(() => isNativeApp());
  const [showDirectLogin, setShowDirectLogin] = useState(false);
  const [isWaitingForCallback, setIsWaitingForCallback] = useState(false);
  const [isCompletingSignIn, setIsCompletingSignIn] = useState(false);
  const [redirectingToApp, setRedirectingToApp] = useState<string | null>(null);
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const hasAttemptedAppRedirectRef = useRef(false);

  const triggerAppRedirect = (target: string) => {
    setIsCompletingSignIn(false);
    setRedirectingToApp(target);
    try {
      sessionStorage.setItem('chatpilot_relay_active', '1');
      sessionStorage.setItem('chatpilot_relay_done', '1');
    } catch {}
    if (!hasAttemptedAppRedirectRef.current) {
      hasAttemptedAppRedirectRef.current = true;
      setTimeout(() => {
        try {
          window.location.href = target;
        } catch {}
      }, 200);
    }
  };

  // Active Device Conflict Dialog state
  const [conflictModal, setConflictModal] = useState<{
    isOpen: boolean;
    activeDevice: { device_name: string; device_type: string; last_active_at?: string };
    credentials: { email: string; password: string };
  } | null>(null);

  // OAuth Blocked / Setup Required Modal
  const [oauthBlockedModal, setOauthBlockedModal] = useState<{
    provider: string;
    errorMsg: string;
    callbackUrl: string;
  } | null>(null);

  const device = getDeviceIdentifier();

  // Cooldown timer for reset link resend
  useEffect(() => {
    if (resendCooldown > 0) {
      const timer = setTimeout(() => setResendCooldown(resendCooldown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [resendCooldown]);

  // Supabase Password Reset Link Recovery Listener & Web OAuth Relay Listener
  useEffect(() => {
    let isMounted = true;
    let pkceFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    // 0. Detect returning from OAuth with return_to for Mobile App bounce
    const params = new URLSearchParams(window.location.search);
    const paramReturnTo = params.get('return_to');
    if (paramReturnTo && paramReturnTo.startsWith('chatpilot://')) {
      setPendingReturnTo(paramReturnTo);
    }
    const returnTo = getPendingReturnTo();
    const hash = window.location.hash;
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
    const code = params.get('code');
    const hasImplicitTokens = Boolean(hash && (hash.includes('access_token=') || hash.includes('refresh_token=')));
    const requestedProvider = params.get('provider');

    const urlError = hashParams.get('error_description') || hashParams.get('error') || params.get('error_description') || params.get('error');
    if (urlError) {
      if (returnTo && returnTo.startsWith('chatpilot://')) {
        clearPendingReturnTo();
        const errorTarget = `${returnTo}#error=${encodeURIComponent(urlError)}`;
        triggerAppRedirect(errorTarget);
        return;
      }
      const formatted = formatFriendlyAuthError(urlError);
      setError(formatted.message);
      setNeedsEmailVerification(formatted.isUnverified);
    }

    if (returnTo && returnTo.startsWith('chatpilot://')) {
      // A. Implicit flow callback (#access_token=...)
      if (hasImplicitTokens) {
        clearPendingReturnTo();
        const target = `${returnTo}${hash}`;
        console.log('[AuthView] Bouncing implicit OAuth callback to native app');
        triggerAppRedirect(target);
        return;
      }

      // B. PKCE flow callback (?code=...)
      if (code) {
        setIsCompletingSignIn(true);
        pkceFallbackTimer = setTimeout(() => {
          if (isMounted && !hasAttemptedAppRedirectRef.current) {
            setIsCompletingSignIn(false);
            setError('Sign-in could not be completed or the link expired. Please try again.');
          }
        }, 6000);

        supabase.auth.getSession().then(({ data: { session } }) => {
          if (session?.access_token) {
            if (pkceFallbackTimer) clearTimeout(pkceFallbackTimer);
            clearPendingReturnTo();
            const target = `${returnTo}#access_token=${session.access_token}&refresh_token=${session.refresh_token || ''}&type=bearer`;
            triggerAppRedirect(target);
          }
        }).catch(() => {
          if (isMounted && !hasAttemptedAppRedirectRef.current) {
            if (pkceFallbackTimer) clearTimeout(pkceFallbackTimer);
            setIsCompletingSignIn(false);
            setError('Sign-in could not be completed. Please try again.');
          }
        });
      } else if (!urlError) {
        // C. Initial launch from native app with ?provider=google|github
        if (requestedProvider === 'google' || requestedProvider === 'github') {
          try {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('provider');
            window.history.replaceState({}, document.title, cleanUrl.toString());
          } catch {}

          if (!autoOAuthTriggeredRef.current) {
            autoOAuthTriggeredRef.current = true;
            setIsCompletingSignIn(true);
            handleSocialLogin(requestedProvider);
          }
        } else {
          // D. No provider switch requested: if an active session already exists, bounce to app
          supabase.auth.getSession().then(({ data: { session } }) => {
            if (session?.access_token) {
              clearPendingReturnTo();
              const target = `${returnTo}#access_token=${session.access_token}&refresh_token=${session.refresh_token || ''}&type=bearer`;
              triggerAppRedirect(target);
            }
          });
        }
      }
    }

    // 1. Detect returning from Supabase password reset link (via URL hash)
    if (hash && (hash.includes('type=recovery') || (hash.includes('access_token=') && hash.includes('type=recovery')))) {
      const token = hashParams.get('access_token');
      if (token) {
        setRecoveryToken(token);
        setMode('create-new-password');
      }
    }

    const handleAuthErrorEvent = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const rawError = detail?.error || 'Authentication failed. Please try again.';
      const formatted = formatFriendlyAuthError(rawError);
      setIsWaitingForCallback(false);
      setSocialLoading(null);
      setError(formatted.message);
      setNeedsEmailVerification(formatted.isUnverified);
    };

    const handleAuthRecoveryEvent = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const token = detail?.accessToken || detail?.token || null;
      if (token) {
        setRecoveryToken(token);
      }
      setIsWaitingForCallback(false);
      setError(null);
      setSuccessMsg(null);
      setNewPassword('');
      setConfirmNewPassword('');
      setMode('create-new-password');
    };

    window.addEventListener('chatpilot:auth_error', handleAuthErrorEvent);
    window.addEventListener('chatpilot:auth_recovery', handleAuthRecoveryEvent);

    // 2. Listen for Supabase PASSWORD_RECOVERY event
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        if (session?.access_token) {
          setRecoveryToken(session.access_token);
        }
        setError(null);
        setMode('create-new-password');
      } else if (event === 'SIGNED_IN' && session) {
        // If logged in on hosted web with return_to, bounce to app
        const currentReturnTo = getPendingReturnTo();
        if (currentReturnTo && currentReturnTo.startsWith('chatpilot://')) {
          clearPendingReturnTo();
          const target = `${currentReturnTo}#access_token=${session.access_token}&refresh_token=${session.refresh_token || ''}&type=bearer`;
          triggerAppRedirect(target);
        }
      }
    });

    return () => {
      isMounted = false;
      if (pkceFallbackTimer) clearTimeout(pkceFallbackTimer);
      window.removeEventListener('chatpilot:auth_error', handleAuthErrorEvent);
      window.removeEventListener('chatpilot:auth_recovery', handleAuthRecoveryEvent);
      subscription.unsubscribe();
    };
  }, []);

  const syncSessionAndAuthenticate = async (
    authedUser: any,
    token: string,
    refreshToken?: string,
    companionToken?: string,
    alreadyPaired = true
  ) => {
    const normalizedUser = formatSupabaseUser({
      id: authedUser?.id,
      email: authedUser?.email,
      user_metadata: { full_name: authedUser?.name },
    });

    if (token && refreshToken) {
      try {
        await supabase.auth.setSession({
          access_token: token,
          refresh_token: refreshToken,
        });
      } catch (e) {
        console.warn('[AuthView] Supabase setSession note:', e);
      }
    }

    if (token) {
      localStorage.setItem('chatpilot_access_token', token);
    }
    if (refreshToken) {
      localStorage.setItem('chatpilot_refresh_token', refreshToken);
    }
    localStorage.setItem('chatpilot_user', JSON.stringify(normalizedUser));

    if (companionToken) {
      setAndroidCompanionCredentials(device.id, companionToken, normalizedUser.name);
    }
    if (companionToken || token) {
      void setWindowsCompanionConfig({
        apiBaseUrl: API_BASE,
        deviceId: device.id,
        deviceToken: companionToken || null,
        accessToken: token || null,
      });
    }

    const params = new URLSearchParams(window.location.search);
    const returnTo = params.get('return_to') || sessionStorage.getItem('chatpilot_return_to');
    if (returnTo && returnTo.startsWith('chatpilot://')) {
      sessionStorage.removeItem('chatpilot_return_to');
      const callbackTarget = `${returnTo}#access_token=${token}&refresh_token=${refreshToken || ''}&user=${encodeURIComponent(JSON.stringify(normalizedUser))}`;
      triggerAppRedirect(callbackTarget);
      return;
    }
    onAuthenticated(normalizedUser, { alreadyPaired });
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);
    setLoading(true);

    try {
      const res = await api.login({
        email,
        password,
        device_name: device.name,
        device_type: device.type,
        device_identifier: device.id,
      });

      if (res.conflict) {
        setConflictModal({
          isOpen: true,
          activeDevice: res.active_device || { device_name: 'Other Device', device_type: 'desktop' },
          credentials: { email, password }
        });
        setLoading(false);
        return;
      }

      if (res.status === 'success') {
        setPassword('');
        if (res.user?.id) identifyUser(res.user.id);
        trackEvent('auth_login_succeeded', { method: 'email' });
        await syncSessionAndAuthenticate(
          res.user,
          res.session?.access_token || '',
          res.session?.refresh_token,
          res.companion_token || res.device_token,
          true
        );
        return;
      }
    } catch (err: any) {
      console.warn('[AuthView] api.login failed, attempting direct Supabase Auth fallback:', err.message);
      try {
        const { data: supaData, error: supaErr } = await supabase.auth.signInWithPassword({
          email,
          password
        });
        if (supaErr) throw supaErr;
        if (supaData?.user && supaData?.session) {
          setPassword('');
          const directUser = formatSupabaseUser(supaData.user);
          if (directUser?.id) identifyUser(directUser.id);
          trackEvent('auth_login_succeeded', { method: 'email', fallback: 'supabase' });
          await syncSessionAndAuthenticate(
            directUser,
            supaData.session.access_token,
            supaData.session.refresh_token,
            undefined,
            false
          );
          return;
        }
      } catch (directErr: any) {
        const rawErrMsg = directErr?.message || err?.message || 'Login failed. Please verify your credentials.';
        trackEvent('auth_login_failed', {
          method: 'email',
          error_code: sanitizeAuthErrorCode(rawErrMsg),
        });
        const formatted = formatFriendlyAuthError(rawErrMsg);
        setError(formatted.message);
        setNeedsEmailVerification(formatted.isUnverified);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleForceLogin = async () => {
    if (!conflictModal) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.forceLogin({
        email: conflictModal.credentials.email,
        password: conflictModal.credentials.password,
        device_name: device.name,
        device_type: device.type,
        device_identifier: device.id,
      });

      if (res.status === 'success') {
        setConflictModal(null);
        if (res.user?.id) identifyUser(res.user.id);
        trackEvent('auth_login_succeeded', { method: 'email', forced_switch: true });
        await syncSessionAndAuthenticate(
          res.user,
          res.session?.access_token || '',
          res.session?.refresh_token,
          res.companion_token || res.device_token,
          true
        );
      }
    } catch (err: any) {
      trackEvent('auth_login_failed', {
        method: 'email',
        forced_switch: true,
        error_code: sanitizeAuthErrorCode(err?.message),
      });
      setError(err.message || 'Force sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);

    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setLoading(true);
    try {
      const res = await api.register({
        email,
        password,
        full_name: fullName,
        phone,
        device_name: device.name,
        device_type: device.type,
        device_identifier: device.id,
      });

      if (res.status === 'success') {
        let accessToken = res.session?.access_token || '';
        let refreshToken = res.session?.refresh_token || '';
        let companionToken = res.companion_token || res.device_token;
        let resolvedUser = res.user;

        // If /register didn't return an active session token, sign in immediately so requests are authenticated
        if (!accessToken) {
          try {
            const loginRes = await api.login({
              email,
              password,
              device_name: device.name,
              device_type: device.type,
              device_identifier: device.id,
            });
            if (loginRes.status === 'success') {
              accessToken = loginRes.session?.access_token || '';
              refreshToken = loginRes.session?.refresh_token || '';
              companionToken = loginRes.companion_token || loginRes.device_token || companionToken;
              resolvedUser = loginRes.user || resolvedUser;
            }
          } catch (loginErr: any) {
            const formatted = formatFriendlyAuthError(loginErr?.message || '');
            if (formatted.isUnverified) {
              if (resolvedUser?.id) identifyUser(resolvedUser.id);
              trackEvent('auth_signup_succeeded', { method: 'email', email_verified: false });
              setPassword('');
              setConfirmPassword('');
              setResendCooldown(60);
              setMode('verify-email');
              return;
            }
          }
        }

        if (accessToken) {
          setPassword('');
          setConfirmPassword('');
          if (resolvedUser?.id) identifyUser(resolvedUser.id);
          trackEvent('auth_signup_succeeded', { method: 'email', email_verified: true });
          await syncSessionAndAuthenticate(
            resolvedUser,
            accessToken,
            refreshToken,
            companionToken,
            true
          );
          return;
        }

        // Email confirmation required
        if (resolvedUser?.id) identifyUser(resolvedUser.id);
        trackEvent('auth_signup_succeeded', { method: 'email', email_verified: false });
        setPassword('');
        setConfirmPassword('');
        setResendCooldown(60);
        setMode('verify-email');
      }
    } catch (err: any) {
      const formatted = formatFriendlyAuthError(err?.message || 'Registration failed.');
      setError(formatted.message);
      setNeedsEmailVerification(formatted.isUnverified);
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    if (resendCooldown > 0) return;
    setResendVerificationLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const redirectUrl = isNative
        ? `${getAuthWebUrl()}?return_to=chatpilot://auth&source=app`
        : window.location.origin;
      const { error: resendErr } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: redirectUrl },
      });
      if (resendErr) throw resendErr;
      setSuccessMsg(`Verification email sent to ${email.trim()}. Please check your inbox.`);
      setResendCooldown(60);
    } catch (err: any) {
      setError(err?.message || 'Failed to resend verification email.');
    } finally {
      setResendVerificationLoading(false);
    }
  };

  const getRecoveryRedirectUrl = (): string => {
    if (isNative) {
      return `${getAuthWebUrl()}?return_to=chatpilot://auth&source=app`;
    }
    return window.location.origin;
  };

  // Screen 1: Send Password Reset Link Email
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!email) {
      setError('Please enter your email address.');
      return;
    }
    setLoading(true);
    const redirectUrl = getRecoveryRedirectUrl();
    try {
      await api.forgotPassword({ email, redirect_to: redirectUrl });
      setSuccessMsg(null);
      setResendCooldown(60);
      setMode('link-sent');
    } catch (err: any) {
      try {
        const { error: supaErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: redirectUrl,
        });
        if (supaErr) throw supaErr;
        setSuccessMsg(null);
        setResendCooldown(60);
        setMode('link-sent');
      } catch (directErr: any) {
        setError(directErr?.message || err?.message || 'Failed to send password reset link.');
      }
    } finally {
      setLoading(false);
    }
  };

  // Resend Reset Link
  const handleResendLink = async () => {
    if (resendCooldown > 0) return;
    setError(null);
    setLoading(true);
    const redirectUrl = getRecoveryRedirectUrl();
    try {
      await api.forgotPassword({ email, redirect_to: redirectUrl });
      setSuccessMsg(`New reset link sent to ${email}`);
      setResendCooldown(60);
    } catch (err: any) {
      try {
        const { error: supaErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: redirectUrl,
        });
        if (supaErr) throw supaErr;
        setSuccessMsg(`New reset link sent to ${email}`);
        setResendCooldown(60);
      } catch (directErr: any) {
        setError(directErr?.message || err?.message || 'Failed to resend reset link.');
      }
    } finally {
      setLoading(false);
    }
  };

  // Screen 3: Create New Password
  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.resetPassword({
        email,
        new_password: newPassword,
        access_token: recoveryToken && recoveryToken !== 'verified' ? recoveryToken : undefined,
      });

      if (res.status === 'success') {
        setNewPassword('');
        setConfirmNewPassword('');
        setSuccessMsg(null);
        setMode('recovery-success');
        return;
      }
    } catch (err: any) {
      try {
        const { error: supaErr } = await supabase.auth.updateUser({ password: newPassword });
        if (supaErr) throw supaErr;
        setNewPassword('');
        setConfirmNewPassword('');
        setSuccessMsg(null);
        setMode('recovery-success');
        return;
      } catch (directErr: any) {
        const formatted = formatFriendlyAuthError(directErr?.message || err?.message || 'Failed to update password.');
        setError(formatted.message);
      }
    } finally {
      setLoading(false);
    }
  };

  // Social Login with Provider Blocked Check & Deep Linking
  const handleSocialLogin = async (provider: 'google' | 'github') => {
    setError(null);
    setSocialLoading(provider);

    const returnTo = getPendingReturnTo();
    if (returnTo) {
      setPendingReturnTo(returnTo);
    }

    // Platform-aware redirect URL:
    // Use exact window.location.origin (never append ?return_to=...) so Supabase
    // Redirect URL matching succeeds identically to web login and never falls back to localhost.
    let redirectUrl = window.location.origin;
    if (isNative) {
      redirectUrl = 'chatpilot://auth';
    }

    try {
      const { data, error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider: provider as any,
        options: {
          redirectTo: redirectUrl,
          skipBrowserRedirect: false
        }
      });

      if (oauthErr) {
        throw oauthErr;
      }
    } catch (err: any) {
      const msg = err.message || '';
      logger_check: {
        // If provider not enabled in Supabase, show the setup instructions
        setOauthBlockedModal({
          provider: provider.charAt(0).toUpperCase() + provider.slice(1),
          errorMsg: msg.includes('not enabled') || msg.includes('validation_failed') || msg.includes('400')
            ? `${provider.toUpperCase()} provider is not enabled in your Supabase Auth project dashboard.`
            : msg,
          callbackUrl: 'https://bxtqwqarxddrnkshwezg.supabase.co/auth/v1/callback'
        });
      }
      setIsCompletingSignIn(false);
      setSocialLoading(null);
    }
  };

  if (redirectingToApp) {
    const isAndroidBrowser = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    const intentUrl = redirectingToApp.startsWith('chatpilot://')
      ? `intent://${redirectingToApp.replace(/^chatpilot:\/\//, '')}#Intent;scheme=chatpilot;package=com.chatpilot.ai.debug;end`
      : redirectingToApp;
    const primaryHref = isAndroidBrowser ? intentUrl : redirectingToApp;

    return (
      <div className="min-h-screen w-full bg-[#fbf7f2] flex items-center justify-center p-4 font-sans">
        <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-sm w-full p-7 text-center space-y-5 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-serif text-xl font-bold text-[#1b1c1a]">
              Sign-In Complete
            </h2>
            <p className="text-xs text-[#46464b] leading-relaxed">
              Tap below to return to the ChatPilot Android app with your signed-in session.
            </p>
          </div>
          <div className="space-y-2.5">
            <a
              href={primaryHref}
              className="block w-full py-3.5 px-4 rounded-xl bg-[#1b1c1a] hover:bg-[#2c2d2a] text-white font-serif text-sm font-bold shadow-md transition"
            >
              Open ChatPilot App
            </a>
            {isAndroidBrowser && (
              <a
                href={redirectingToApp}
                className="block w-full py-2.5 px-4 rounded-xl border border-[#c6c6cb] text-[#46464b] hover:bg-[#f5f3f0] font-sans text-xs font-semibold transition"
              >
                Use Direct Deep Link (chatpilot://)
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (isCompletingSignIn) {
    return (
      <div className="min-h-screen w-full bg-[#fbf7f2] flex items-center justify-center p-4 font-sans">
        <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-sm w-full p-7 text-center space-y-4 shadow-2xl">
          <div className="w-12 h-12 rounded-2xl bg-[#f3d9c3]/50 text-[#ac3400] flex items-center justify-center mx-auto">
            <div className="w-6 h-6 border-2 border-[#ac3400] border-t-transparent rounded-full animate-spin" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-serif text-xl font-bold text-[#1b1c1a]">Completing sign-in...</h2>
            <p className="text-xs text-[#46464b] leading-relaxed">
              Verifying your session and preparing to return you to the ChatPilot app.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (isNative && !showDirectLogin) {
    return (
      <MobileWelcomeView
        onOpenBrowserLogin={(provider) => {
          setIsWaitingForCallback(true);
          setError(null);
          openAuthInSystemBrowser(undefined, provider);
        }}
        onAuthenticated={onAuthenticated}
        isWaitingForCallback={isWaitingForCallback}
        initialError={error}
      />
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#fbf7f2] flex items-center justify-center p-4 md:p-8 font-sans relative overflow-hidden selection:bg-[#ac3400] selection:text-white">
      {/* Background Soft Organic Waves (matching image palette) */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -bottom-24 -left-20 w-[600px] h-[350px] bg-gradient-to-tr from-[#f3d9c3] via-[#f9e9dc] to-transparent rounded-[100%] opacity-70 blur-xl" />
        <div className="absolute -top-32 -right-20 w-[550px] h-[350px] bg-gradient-to-bl from-[#f7e3d2] via-[#faefe5] to-transparent rounded-[100%] opacity-60 blur-xl" />
        <div className="absolute bottom-0 left-0 right-0 h-28 bg-gradient-to-t from-[#f6decb]/40 to-transparent" />
      </div>

      {/* Main Container Card (matching Desktop & Tablet view from reference image) */}
      <div className="w-full max-w-5xl bg-[#fdfaf6]/90 backdrop-blur-md border border-[#ede5dc] rounded-[2.5rem] shadow-xl overflow-hidden relative z-10 grid grid-cols-1 lg:grid-cols-12 min-h-[640px]">

        {/* ==================== LEFT HERO PANEL ==================== */}
        <div className="lg:col-span-6 p-8 md:p-12 flex flex-col justify-between relative border-b lg:border-b-0 lg:border-r border-[#ede5dc]/60">
          {/* Brand Header */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#1b1c1a] text-[#f8a88b] flex items-center justify-center shadow-md shadow-[#1b1c1a]/10">
                <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="14" x="3" y="6" rx="3" />
                  <path d="M12 2v4" />
                  <circle cx="8.5" cy="12.5" r="1.5" fill="currentColor" />
                  <circle cx="15.5" cy="12.5" r="1.5" fill="currentColor" />
                  <path d="M9 16h6" />
                </svg>
              </div>
              <div>
                <h1 className="font-serif text-xl font-bold tracking-tight text-[#1b1c1a] leading-tight">
                  ChatPilot AI
                </h1>
                <p className="text-[11px] text-[#76777c] font-sans">
                  Personal AI Companion
                </p>
              </div>
            </div>
            {!isNativeApp() && (
              <DownloadAppButton onClick={() => setIsDownloadOpen(true)} label="Get App" />
            )}
          </div>

          {/* Center 3D Cute Robot Character with Floating Icons */}
          <div className="my-8 flex flex-col items-center justify-center relative">
            {/* Concentric radar floor glow */}
            <div className="relative w-64 h-56 flex items-center justify-center">
              {/* Ellipse rings */}
              <div className="absolute bottom-2 w-52 h-14 rounded-[100%] border border-[#e8cbb6] opacity-60" />
              <div className="absolute bottom-0 w-64 h-18 rounded-[100%] border border-[#eed7c7] opacity-40" />

              {/* 3D Cute Robot SVG Illustration */}
              <div className="relative z-10 flex flex-col items-center">
                {/* Speech Bubble */}
                <div className="mb-1 ml-14 bg-white border border-[#ebd6c7] px-3 py-1 rounded-2xl shadow-sm flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#c84b1a]"></span>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#c84b1a]"></span>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#c84b1a]"></span>
                </div>

                {/* Robot Head */}
                <div className="relative">
                  {/* Left antenna */}
                  <div className="absolute -top-4 left-3 w-1.5 h-5 bg-[#d7784f] rounded-full transform -rotate-12 flex flex-col items-center">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#f1956c] -mt-1 shadow-xs" />
                  </div>
                  {/* Right antenna */}
                  <div className="absolute -top-4 right-3 w-1.5 h-5 bg-[#d7784f] rounded-full transform rotate-12 flex flex-col items-center">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#f1956c] -mt-1 shadow-xs" />
                  </div>

                  {/* Head block */}
                  <div className="w-28 h-24 bg-gradient-to-b from-[#f29f79] via-[#e57f52] to-[#c85e33] rounded-[2rem] shadow-xl border-2 border-white/60 flex items-center justify-center p-3 relative overflow-hidden">
                    {/* Soft specular highlight */}
                    <div className="absolute top-1 left-3 right-3 h-5 bg-white/30 rounded-full blur-[1px]" />

                    {/* Cute eyes */}
                    <div className="flex gap-6 items-center">
                      <div className="w-2.5 h-5 bg-[#1b1c1a] rounded-full" />
                      <div className="w-2.5 h-5 bg-[#1b1c1a] rounded-full" />
                    </div>
                  </div>

                  {/* Cute blush cheeks */}
                  <div className="absolute bottom-4 left-2 w-3 h-1.5 rounded-full bg-[#ff7474]/50 blur-[0.5px]" />
                  <div className="absolute bottom-4 right-2 w-3 h-1.5 rounded-full bg-[#ff7474]/50 blur-[0.5px]" />
                </div>
              </div>

              {/* Floating App Badge: WhatsApp (Green) */}
              <div className="absolute left-2 top-14 w-9 h-9 rounded-2xl bg-white shadow-md border border-[#c6e9cf] flex items-center justify-center animate-bounce duration-1000">
                <svg className="w-5 h-5 text-[#25D366]" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0012.04 2zm5.78 14.07c-.24.68-1.4 1.34-1.95 1.42-.51.08-1.18.12-3.41-.8-2.85-1.18-4.67-4.08-4.81-4.27-.14-.19-1.16-1.55-1.16-2.95 0-1.41.73-2.1 1-2.39.24-.26.54-.33.72-.33.18 0 .36 0 .52.01.17.01.4.06.62.59.24.57.81 1.98.88 2.12.07.14.12.31.02.49-.09.19-.14.31-.29.47-.14.17-.3.37-.43.5-.14.14-.29.3-.12.59.17.29.74 1.22 1.6 1.98 1.1 0.98 2.03 1.28 2.32 1.43.29.14.46.12.63-.07.17-.19.73-.85.92-1.14.19-.29.39-.24.65-.14.26.1 1.66.78 1.95.93.29.14.48.22.55.33.07.12.07.7-.17 1.38z" />
                </svg>
              </div>

              {/* Floating App Badge: Gmail (Envelope) */}
              <div className="absolute right-3 top-10 w-9 h-9 rounded-2xl bg-white shadow-md border border-[#fbd4c6] flex items-center justify-center animate-pulse">
                <svg className="w-5 h-5 text-[#c84b1a]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="20" height="16" x="2" y="4" rx="2" />
                  <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                </svg>
              </div>

              {/* Floating App Badge: Google Drive (Triangle) */}
              <div className="absolute right-5 bottom-8 w-9 h-9 rounded-2xl bg-white shadow-md border border-[#d2e3fc] flex items-center justify-center">
                <svg className="w-5 h-5" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M8.2 2.5L2.3 12.8l4.4 7.7 5.9-10.3z" />
                  <path fill="#0F9D58" d="M15.8 2.5H8.2l5.9 10.3h7.6z" />
                  <path fill="#FFBA00" d="M21.7 12.8H14.1L8.2 23h7.6z" />
                </svg>
              </div>
            </div>
          </div>

          {/* Headline & Description (Times New Roman / font-serif) */}
          <div className="space-y-3">
            <h2 className="font-serif text-3xl md:text-4xl font-bold text-[#1b1c1a] tracking-tight leading-[1.2]">
              Your AI assistant <br />
              for <span className="text-[#c84b1a]">WhatsApp</span> and more
            </h2>
            <p className="text-sm text-[#5e5f63] leading-relaxed max-w-md">
              Automate replies, manage contacts, and get intelligent assistance — all in one place.
            </p>
          </div>

          {/* Feature Badges Footer */}
          <div className="pt-6 grid grid-cols-3 gap-2 border-t border-[#ede5dc]/60">
            <div className="flex flex-col items-center text-center p-2 rounded-xl bg-white/70 border border-[#ede5dc]/60 shadow-2xs">
              <Zap className="w-4 h-4 text-[#c84b1a] mb-1" />
              <span className="font-serif text-xs font-bold text-[#1b1c1a]">Auto Reply</span>
            </div>
            <div className="flex flex-col items-center text-center p-2 rounded-xl bg-white/70 border border-[#ede5dc]/60 shadow-2xs">
              <Layers className="w-4 h-4 text-[#c84b1a] mb-1" />
              <span className="font-serif text-xs font-bold text-[#1b1c1a]">Multi-Model AI</span>
            </div>
            <div className="flex flex-col items-center text-center p-2 rounded-xl bg-white/70 border border-[#ede5dc]/60 shadow-2xs">
              <LayoutGrid className="w-4 h-4 text-[#c84b1a] mb-1" />
              <span className="font-serif text-xs font-bold text-[#1b1c1a]">App Integrations</span>
            </div>
          </div>
        </div>

        {/* ==================== RIGHT FORM CARD ==================== */}
        <div className="lg:col-span-6 p-6 sm:p-10 md:p-12 flex flex-col justify-center bg-white/95">
          <div className="max-w-md w-full mx-auto space-y-6">

            {isNative && showDirectLogin && (
              <button
                type="button"
                onClick={() => setShowDirectLogin(false)}
                className="text-xs font-mono text-[#c84b1a] hover:underline flex items-center gap-1 mb-2"
              >
                ← Back to Mobile Welcome Screen
              </button>
            )}

            {/* Form Header */}
            <div>
              <h2 className="font-serif text-3xl md:text-4xl font-bold tracking-tight text-[#1b1c1a]">
                {mode === 'login' ? 'Welcome back'
                  : mode === 'register' ? 'Create Account'
                    : mode === 'forgot' ? 'Forgot your password?'
                      : mode === 'link-sent' ? 'Reset Link Sent'
                        : mode === 'verify-email' ? 'Verify Your Email'
                          : mode === 'create-new-password' ? 'Create New Password'
                            : 'Password Updated'}
              </h2>
              <p className="text-xs md:text-sm text-[#76777c] mt-1 font-sans">
                {mode === 'login' ? 'Your personal AI companion is ready.'
                  : mode === 'register' ? 'Join ChatPilot AI to automate and assist.'
                    : mode === 'forgot' ? 'Enter your registered email address to receive a password reset link.'
                      : mode === 'link-sent' ? `We sent a reset link to ${email || 'your email'}. Tap the link to change your password.`
                        : mode === 'verify-email' ? `Confirm your email address (${email || 'your email'}) to activate your account.`
                          : mode === 'create-new-password' ? 'Set a strong new password for your account.'
                            : 'Your credentials have been securely updated.'}
              </p>
            </div>

            {/* Error or Success Alerts */}
            {error && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl space-y-2 text-xs text-rose-800 animate-in fade-in">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{error}</span>
                </div>
                {needsEmailVerification && email.trim() && (
                  <button
                    type="button"
                    onClick={handleResendVerification}
                    disabled={resendVerificationLoading || resendCooldown > 0}
                    className="w-full py-1.5 px-3 rounded-lg bg-white border border-rose-300 text-rose-800 font-semibold text-[11px] hover:bg-rose-100/60 transition flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    <Send className="w-3 h-3" />
                    <span>
                      {resendVerificationLoading
                        ? 'Sending verification...'
                        : resendCooldown > 0
                          ? `Resend in ${resendCooldown}s`
                          : 'Resend Verification Email'}
                    </span>
                  </button>
                )}
              </div>
            )}
            {successMsg && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2.5 text-xs text-emerald-800 animate-in fade-in">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            {/* Form Body */}
            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                {/* Email Address */}
                <div className="space-y-1">
                  <div className="relative flex items-center">
                    <Mail className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Email address"
                      className="w-full pl-10 pr-4 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                    />
                  </div>
                </div>

                {/* Password */}
                <div className="space-y-1">
                  <div className="relative flex items-center">
                    <Lock className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password"
                      className="w-full pl-10 pr-11 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3.5 text-[#8a8b90] hover:text-[#1b1c1a] transition p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Remember Me & Forgot Password */}
                <div className="flex items-center justify-between text-xs pt-0.5">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="hidden"
                    />
                    <div className={`w-4 h-4 rounded-md border flex items-center justify-center transition ${rememberMe ? 'bg-[#c84b1a] border-[#c84b1a] text-white' : 'border-[#c6c6cb] bg-white'
                      }`}>
                      {rememberMe && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                    <span className="text-[#46464b] font-medium">Remember me</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => { setMode('forgot'); setError(null); }}
                    className="text-[#c84b1a] hover:underline font-semibold"
                  >
                    Forgot password?
                  </button>
                </div>

                {/* Sign In Primary Pill Button */}
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#c84b1a] to-[#a3370b] hover:from-[#b94415] hover:to-[#923008] active:scale-[0.99] text-white font-serif text-base font-bold tracking-wide shadow-md shadow-[#c84b1a]/25 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="space-y-3.5">
                <div className="relative flex items-center">
                  <User className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Full name"
                    className="w-full pl-10 pr-4 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                  />
                </div>

                <div className="relative flex items-center">
                  <Mail className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email address"
                    className="w-full pl-10 pr-4 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                  />
                </div>

                <div className="relative flex items-center">
                  <Phone className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="WhatsApp phone number"
                    className="w-full pl-10 pr-4 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                  />
                </div>

                <div className="relative flex items-center">
                  <Lock className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full pl-10 pr-11 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3.5 text-[#8a8b90] hover:text-[#1b1c1a] transition p-1"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <div className="relative flex items-center">
                  <Lock className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm password"
                    className="w-full pl-10 pr-11 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-3.5 text-[#8a8b90] hover:text-[#1b1c1a] transition p-1"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#c84b1a] to-[#a3370b] hover:from-[#b94415] hover:to-[#923008] text-white font-serif text-base font-bold tracking-wide shadow-md shadow-[#c84b1a]/25 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <span>{loading ? 'Creating Account...' : 'Create Account'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {/* SCREEN 1: FORGOT PASSWORD (EMAIL RESET LINK) */}
            {mode === 'forgot' && (
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div className="space-y-1">
                  <div className="relative flex items-center">
                    <Mail className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter registered email address"
                      className="w-full pl-10 pr-4 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#c84b1a] to-[#a3370b] hover:from-[#b94415] hover:to-[#923008] text-white font-serif text-base font-bold tracking-wide shadow-md shadow-[#c84b1a]/25 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <span>{loading ? 'Sending link...' : 'Send Reset Link'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); }}
                  className="w-full text-center text-xs text-[#76777c] hover:text-[#1b1c1a] transition"
                >
                  ← Back to Sign In
                </button>
              </form>
            )}

            {/* SCREEN 2: RESET LINK SENT CONFIRMATION */}
            {mode === 'link-sent' && (
              <div className="space-y-6 text-center py-2 animate-in fade-in">
                <div className="w-16 h-16 mx-auto rounded-3xl bg-[#fff2ed] border border-[#fbd4c6] flex items-center justify-center shadow-xs">
                  <Mail className="w-8 h-8 text-[#c84b1a]" />
                </div>
                <div className="space-y-2">
                  <h3 className="font-serif text-2xl font-bold text-[#1b1c1a]">
                    Check your email inbox
                  </h3>
                  <p className="text-xs md:text-sm text-[#5e5f63] leading-relaxed max-w-sm mx-auto">
                    We sent a password reset link to <strong className="text-[#1b1c1a] font-mono">{email}</strong>.
                    Touch the link in your email to choose your new password.
                  </p>
                </div>

                <div className="p-3 bg-[#fbf9f6] border border-[#ede5dc] rounded-2xl flex items-center justify-between text-xs text-[#5e5f63]">
                  <span>Didn't receive the email?</span>
                  {resendCooldown > 0 ? (
                    <span className="font-mono text-[#c84b1a] font-bold">Resend in {resendCooldown}s</span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleResendLink}
                      disabled={loading}
                      className="text-[#c84b1a] hover:underline font-bold"
                    >
                      Resend link
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); }}
                  className="w-full text-center text-xs text-[#76777c] hover:text-[#1b1c1a] transition pt-2"
                >
                  ← Back to Sign In
                </button>
              </div>
            )}

            {/* SCREEN 2B: EMAIL VERIFICATION PENDING */}
            {mode === 'verify-email' && (
              <div className="space-y-6 text-center py-2 animate-in fade-in">
                <div className="w-16 h-16 mx-auto rounded-3xl bg-[#fff2ed] border border-[#fbd4c6] flex items-center justify-center shadow-xs">
                  <Mail className="w-8 h-8 text-[#c84b1a]" />
                </div>
                <div className="space-y-2">
                  <div className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono text-[10px] font-bold uppercase">
                    Verification Pending
                  </div>
                  <h3 className="font-serif text-2xl font-bold text-[#1b1c1a]">
                    Confirm your email address
                  </h3>
                  <p className="text-xs md:text-sm text-[#5e5f63] leading-relaxed max-w-sm mx-auto">
                    We sent a verification link to <strong className="text-[#1b1c1a] font-mono">{email}</strong>.
                    Please click the link in your email before signing in.
                  </p>
                </div>

                <div className="p-3 bg-[#fbf9f6] border border-[#ede5dc] rounded-2xl flex items-center justify-between text-xs text-[#5e5f63]">
                  <span>Didn't receive the email?</span>
                  {resendCooldown > 0 ? (
                    <span className="font-mono text-[#c84b1a] font-bold">Resend in {resendCooldown}s</span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleResendVerification}
                      disabled={resendVerificationLoading}
                      className="text-[#c84b1a] hover:underline font-bold"
                    >
                      {resendVerificationLoading ? 'Sending...' : 'Resend verification'}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); setNeedsEmailVerification(false); }}
                  className="w-full text-center text-xs text-[#76777c] hover:text-[#1b1c1a] transition pt-2"
                >
                  ← Back to Sign In
                </button>
              </div>
            )}

            {/* SCREEN 3: CREATE NEW PASSWORD */}
            {mode === 'create-new-password' && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div className="space-y-1">
                  <div className="relative flex items-center">
                    <Lock className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New password (min 6 characters)"
                      className="w-full pl-10 pr-11 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                      className="absolute right-3.5 text-[#8a8b90] hover:text-[#1b1c1a] transition p-1"
                    >
                      {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="relative flex items-center">
                    <Lock className="w-4 h-4 text-[#8a8b90] absolute left-3.5 pointer-events-none" />
                    <input
                      type={showConfirmNewPassword ? 'text' : 'password'}
                      required
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Confirm new password"
                      className="w-full pl-10 pr-11 py-3 bg-[#fbf9f6] border border-[#e3dad1] rounded-xl text-sm text-[#1b1c1a] placeholder:text-[#9c9da2] focus:outline-none focus:border-[#c84b1a] focus:bg-white transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmNewPassword(!showConfirmNewPassword)}
                      aria-label={showConfirmNewPassword ? 'Hide confirm new password' : 'Show confirm new password'}
                      className="absolute right-3.5 text-[#8a8b90] hover:text-[#1b1c1a] transition p-1"
                    >
                      {showConfirmNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#c84b1a] to-[#a3370b] hover:from-[#b94415] hover:to-[#923008] text-white font-serif text-base font-bold tracking-wide shadow-md shadow-[#c84b1a]/25 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <span>{loading ? 'Updating password...' : 'Update Password'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {/* SCREEN 4: SUCCESS */}
            {mode === 'recovery-success' && (
              <div className="space-y-6 text-center py-4">
                <div className="w-16 h-16 mx-auto rounded-3xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shadow-md shadow-emerald-500/10 animate-in zoom-in-95">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600" />
                </div>
                <div>
                  <h3 className="font-serif text-2xl font-bold text-[#1b1c1a]">
                    Password updated successfully.
                  </h3>
                  <p className="text-xs text-[#76777c] mt-1.5 max-w-xs mx-auto">
                    Your password has been changed securely. You can now sign in with your new credentials.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setSuccessMsg('Please sign in with your new password.');
                  }}
                  className="w-full py-3.5 rounded-xl bg-[#1b1c1a] hover:bg-[#2c2d2a] text-white font-serif text-base font-bold tracking-wide shadow-md transition"
                >
                  Return to Login
                </button>
              </div>
            )}

            {/* Social Logins Divider (or continue with) */}
            {(mode === 'login' || mode === 'register') && (
              <div className="space-y-4 pt-1">
                <div className="relative flex items-center justify-center">
                  <div className="border-t border-[#ede5dc] w-full" />
                  <span className="bg-white px-3 text-[11px] font-sans text-[#8a8b90] uppercase tracking-wider relative">
                    or continue with
                  </span>
                </div>

                {/* Social Login Options: Google and GitHub only */}
                <div className="hidden sm:block space-y-2.5">
                  {/* Google */}
                  <button
                    type="button"
                    onClick={() => handleSocialLogin('google')}
                    disabled={Boolean(socialLoading)}
                    className="w-full py-2.5 px-4 bg-white hover:bg-[#faf7f4] border border-[#e3dad1] rounded-xl flex items-center justify-center gap-3 text-xs font-semibold text-[#1b1c1a] shadow-2xs transition active:scale-[0.99]"
                  >
                    <svg className="w-4 h-4" viewBox="0 0 24 24">
                      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                    </svg>
                    <span>Continue with Google</span>
                  </button>

                  {/* GitHub */}
                  <button
                    type="button"
                    onClick={() => handleSocialLogin('github')}
                    disabled={Boolean(socialLoading)}
                    className="w-full py-2.5 px-4 bg-white hover:bg-[#faf7f4] border border-[#e3dad1] rounded-xl flex items-center justify-center gap-3 text-xs font-semibold text-[#1b1c1a] shadow-2xs transition active:scale-[0.99]"
                  >
                    <svg className="w-4 h-4 fill-current text-[#1b1c1a]" viewBox="0 0 24 24">
                      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                    </svg>
                    <span>Continue with GitHub</span>
                  </button>
                </div>

                {/* Mobile Circular Social Badges */}
                <div className="sm:hidden flex items-center justify-center gap-3.5 pt-1">
                  <button
                    type="button"
                    onClick={() => handleSocialLogin('google')}
                    disabled={Boolean(socialLoading)}
                    className="w-12 h-12 bg-white hover:bg-[#faf7f4] border border-[#e3dad1] rounded-2xl flex items-center justify-center shadow-xs transition active:scale-95"
                    title="Sign in with Google"
                  >
                    <svg className="w-5 h-5" viewBox="0 0 24 24">
                      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSocialLogin('github')}
                    disabled={Boolean(socialLoading)}
                    className="w-12 h-12 bg-white hover:bg-[#faf7f4] border border-[#e3dad1] rounded-2xl flex items-center justify-center shadow-xs transition active:scale-95"
                    title="Sign in with GitHub"
                  >
                    <svg className="w-5 h-5 fill-current text-[#1b1c1a]" viewBox="0 0 24 24">
                      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                    </svg>
                  </button>
                </div>

                {/* Footer Switcher */}
                <div className="pt-2 text-center text-xs text-[#76777c]">
                  {mode === 'login' ? (
                    <p>
                      Don't have an account?{' '}
                      <button
                        type="button"
                        onClick={() => { setMode('register'); setError(null); }}
                        className="text-[#c84b1a] font-bold hover:underline"
                      >
                        Create Account
                      </button>
                    </p>
                  ) : (
                    <p>
                      Already have an account?{' '}
                      <button
                        type="button"
                        onClick={() => { setMode('login'); setError(null); }}
                        className="text-[#c84b1a] font-bold hover:underline"
                      >
                        Sign In
                      </button>
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ==================== OAUTH BLOCKED / CONFIGURATION REQUIRED MODAL ==================== */}
      {oauthBlockedModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-lg w-full p-6 sm:p-8 space-y-5 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-[#ede5dc]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-serif text-lg font-bold text-[#1b1c1a]">
                    {oauthBlockedModal.provider} Login Blocked
                  </h3>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-100 text-amber-800">
                    BLOCKED — SETUP REQUIRED
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOauthBlockedModal(null)}
                className="text-[#76777c] hover:text-[#1b1c1a] p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[#46464b] leading-relaxed">
              Real OAuth requires registered client credentials. Supabase reported:
            </p>
            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl font-mono text-xs text-rose-800">
              {oauthBlockedModal.errorMsg}
            </div>

            <div className="space-y-3 pt-1 text-xs text-[#46464b]">
              <div className="font-semibold text-[#1b1c1a]">Required Provider Setup Steps:</div>
              <ol className="list-decimal pl-4 space-y-1.5 text-[11px] text-[#5e5f63]">
                <li>Open your <strong>Supabase Dashboard</strong> ➔ <em>Authentication</em> ➔ <em>Providers</em>.</li>
                <li>Find <strong>{oauthBlockedModal.provider}</strong> and toggle it <strong>ON</strong>.</li>
                <li>Enter your Client ID and Client Secret from your {oauthBlockedModal.provider} Developer Console.</li>
                <li>Set the authorized OAuth Redirect URI to the address below:</li>
              </ol>

              <div className="p-3 bg-[#fbf9f6] border border-[#ede5dc] rounded-xl flex items-center justify-between gap-2 font-mono text-[11px] text-[#1b1c1a]">
                <span className="truncate">{oauthBlockedModal.callbackUrl}</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(oauthBlockedModal.callbackUrl);
                    setSuccessMsg('Callback URL copied to clipboard!');
                    setTimeout(() => setSuccessMsg(null), 3000);
                  }}
                  className="px-2.5 py-1 bg-white hover:bg-[#ede5dc] border border-[#c6c6cb] rounded-lg text-xs font-sans font-semibold transition shrink-0"
                >
                  Copy URL
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => setOauthBlockedModal(null)}
                className="w-full py-2.5 rounded-xl bg-[#1b1c1a] hover:bg-[#2c2d2a] text-white text-xs font-serif font-bold transition"
              >
                I Understand
              </button>
            </div>
          </div>
        </div>
      )}
      {conflictModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-md w-full p-6 space-y-5 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-center gap-3 text-amber-700">
              <div className="w-10 h-10 rounded-2xl bg-amber-100 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-serif text-lg font-bold text-[#1b1c1a]">Active Session Detected</h3>
                <p className="text-xs text-[#76777c] font-sans">Single-device policy enforcement</p>
              </div>
            </div>

            <p className="text-xs text-[#46464b] leading-relaxed">
              Your account is currently active on <strong className="text-[#1b1c1a]">{conflictModal.activeDevice.device_name}</strong> ({conflictModal.activeDevice.device_type}).
              To protect your private WhatsApp messages, ChatPilot only allows one active device at a time.
            </p>

            <div className="p-3 bg-[#fbf9f6] rounded-xl border border-[#ede5dc] text-xs text-[#76777c] space-y-1 font-mono">
              <div>DEVICE: {conflictModal.activeDevice.device_name}</div>
              <div>TYPE: {conflictModal.activeDevice.device_type.toUpperCase()}</div>
              <div>STATUS: ACTIVE SESSION</div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConflictModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-[#c6c6cb] text-xs font-semibold text-[#46464b] hover:bg-[#f5f3f0] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleForceLogin}
                disabled={loading}
                className="flex-1 py-2.5 rounded-xl bg-[#c84b1a] hover:bg-[#a3370b] text-white text-xs font-serif font-bold shadow-md transition flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign In Here (Switch)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <DownloadAppModal isOpen={isDownloadOpen} onClose={() => setIsDownloadOpen(false)} />

    </div>
  );
};
