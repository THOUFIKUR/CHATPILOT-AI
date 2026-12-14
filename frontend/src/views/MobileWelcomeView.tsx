import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  ExternalLink,
  ShieldCheck,
  Bot,
  ArrowRight,
  Lock,
  CheckCircle2,
  RefreshCw,
  Mail,
  KeyRound,
  Eye,
  EyeOff,
  User,
  Phone,
  AlertTriangle,
  Send,
} from 'lucide-react';
import { SecretIndicator } from '../components/SecretIndicator';
import { api, API_BASE } from '../lib/api';
import { setWindowsCompanionConfig } from '../lib/windowsCompanion';
import {
  supabase,
  getDeviceIdentifier,
  formatSupabaseUser,
  setAndroidCompanionCredentials,
  type ChatPilotUser,
} from '../lib/supabase';
import { getAuthWebUrl, isNativeApp } from '../lib/authBrowser';
import { identifyUser, sanitizeAuthErrorCode, trackEvent } from '../lib/analytics';

type MobileAuthMode =
  | 'welcome'
  | 'signin'
  | 'signup'
  | 'forgot'
  | 'link-sent'
  | 'reset-password'
  | 'recovery-success'
  | 'verify-email';

interface MobileWelcomeViewProps {
  onOpenBrowserLogin: (provider?: 'google' | 'github') => void;
  onAuthenticated: (user: ChatPilotUser, options?: { alreadyPaired?: boolean }) => void;
  isWaitingForCallback?: boolean;
  initialError?: string | null;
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
      message: 'Invalid email or password. Please double-check your credentials and try again.',
      isUnverified: false,
    };
  }
  return { message: rawMsg, isUnverified: false };
}

export const MobileWelcomeView: React.FC<MobileWelcomeViewProps> = ({
  onOpenBrowserLogin,
  onAuthenticated,
  isWaitingForCallback = false,
  initialError = null,
}) => {
  const [mode, setMode] = useState<MobileAuthMode>('welcome');
  const [openingProvider, setOpeningProvider] = useState<'google' | 'github' | 'browser' | null>(null);

  // Form fields (never persisted to storage)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');

  // Recovery fields
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [recoveryToken, setRecoveryToken] = useState<string | null>(null);

  // Visibility toggles
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  // Feedback states
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState<string | null>(initialError);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const pendingGoogleNonceRef = useRef<string | null>(null);

  const device = getDeviceIdentifier();

  useEffect(() => {
    if (initialError) {
      const formatted = formatFriendlyAuthError(initialError);
      setError(formatted.message);
      setNeedsEmailVerification(formatted.isUnverified);
    }
  }, [initialError]);

  useEffect(() => {
    if (resendCooldown > 0) {
      const timer = setTimeout(() => setResendCooldown((prev) => prev - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [resendCooldown]);

  // Listen for deep-link auth errors, recovery tokens, and Supabase PASSWORD_RECOVERY
  useEffect(() => {
    const handleAuthError = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const rawError = detail?.error || 'Authentication failed. Please try again.';
      trackEvent('auth_login_failed', {
        method: 'oauth',
        error_code: sanitizeAuthErrorCode(rawError),
      });
      const formatted = formatFriendlyAuthError(rawError);
      setError(formatted.message);
      setNeedsEmailVerification(formatted.isUnverified);
      setSuccessMsg(null);
      setOpeningProvider(null);
    };

    const handleAuthRecovery = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const token = detail?.accessToken || detail?.token || null;
      if (token) {
        setRecoveryToken(token);
      }
      setError(null);
      setSuccessMsg(null);
      setPassword('');
      setConfirmPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setMode('reset-password');
    };

    window.addEventListener('chatpilot:auth_error', handleAuthError);
    window.addEventListener('chatpilot:auth_recovery', handleAuthRecovery);

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        if (session?.access_token) {
          setRecoveryToken(session.access_token);
        }
        setError(null);
        setSuccessMsg(null);
        setMode('reset-password');
      }
    });

    return () => {
      window.removeEventListener('chatpilot:auth_error', handleAuthError);
      window.removeEventListener('chatpilot:auth_recovery', handleAuthRecovery);
      subscription.unsubscribe();
    };
  }, []);

  const switchMode = (nextMode: MobileAuthMode) => {
    setMode(nextMode);
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setShowNewPassword(false);
    setShowConfirmNewPassword(false);
  };

  const finalizeMobileLogin = async (
    userObj: any,
    accessToken: string,
    refreshToken?: string,
    companionToken?: string,
    alreadyPaired = true
  ) => {
    const normalizedUser = formatSupabaseUser({
      id: userObj?.id,
      email: userObj?.email,
      user_metadata: { full_name: userObj?.name || userObj?.user_metadata?.full_name },
    });

    if (accessToken && refreshToken) {
      try {
        await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
      } catch (e) {
        console.warn('[MobileWelcomeView] Supabase setSession note:', e);
      }
    }

    if (accessToken) {
      localStorage.setItem('chatpilot_access_token', accessToken);
    }
    if (refreshToken) {
      localStorage.setItem('chatpilot_refresh_token', refreshToken);
    }
    localStorage.setItem('chatpilot_user', JSON.stringify(normalizedUser));

    if (companionToken) {
      setAndroidCompanionCredentials(device.id, companionToken, normalizedUser.name);
    }
    if (companionToken || accessToken) {
      void setWindowsCompanionConfig({
        apiBaseUrl: API_BASE,
        deviceId: device.id,
        deviceToken: companionToken || null,
        accessToken: accessToken || null,
      });
    }

    setPassword('');
    setConfirmPassword('');
    onAuthenticated(normalizedUser, { alreadyPaired });
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);

    try {
      const res = await api.login({
        email: email.trim(),
        password,
        device_name: device.name,
        device_type: device.type,
        device_identifier: device.id,
      });

      if (res.conflict) {
        const forceRes = await api.forceLogin({
          email: email.trim(),
          password,
          device_name: device.name,
          device_type: device.type,
          device_identifier: device.id,
        });
        if (forceRes.status === 'success') {
          if (forceRes.user?.id) identifyUser(forceRes.user.id);
          trackEvent('auth_login_succeeded', { method: 'email', forced_switch: true });
          await finalizeMobileLogin(
            forceRes.user,
            forceRes.session?.access_token || '',
            forceRes.session?.refresh_token,
            forceRes.companion_token || forceRes.device_token,
            true
          );
          return;
        }
      }

      if (res.status === 'success') {
        if (res.user?.id) identifyUser(res.user.id);
        trackEvent('auth_login_succeeded', { method: 'email' });
        await finalizeMobileLogin(
          res.user,
          res.session?.access_token || '',
          res.session?.refresh_token,
          res.companion_token || res.device_token,
          true
        );
        return;
      }
    } catch (err: any) {
      console.warn('[MobileWelcomeView] api.login failed, trying direct Supabase fallback:', err.message);
      try {
        const { data: supaData, error: supaErr } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (supaErr) throw supaErr;
        if (supaData?.user && supaData?.session) {
          const directUser = formatSupabaseUser(supaData.user);
          if (directUser?.id) identifyUser(directUser.id);
          trackEvent('auth_login_succeeded', { method: 'email', fallback: 'supabase' });
          await finalizeMobileLogin(
            directUser,
            supaData.session.access_token,
            supaData.session.refresh_token,
            undefined,
            false
          );
          return;
        }
      } catch (directErr: any) {
        const rawErrMsg = directErr?.message || err?.message || 'Sign in failed.';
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

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);

    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.register({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        phone: phone.trim() || undefined,
        device_name: device.name,
        device_type: device.type,
        device_identifier: device.id,
      });

      if (res.status === 'success') {
        let accessToken = res.session?.access_token || '';
        let refreshToken = res.session?.refresh_token || '';
        let companionToken = res.companion_token || res.device_token;
        let resolvedUser = res.user;

        if (!accessToken) {
          try {
            const loginRes = await api.login({
              email: email.trim(),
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
          if (resolvedUser?.id) identifyUser(resolvedUser.id);
          trackEvent('auth_signup_succeeded', { method: 'email', email_verified: true });
          await finalizeMobileLogin(resolvedUser, accessToken, refreshToken, companionToken, true);
          return;
        }

        // Account created but awaiting email verification
        if (resolvedUser?.id) identifyUser(resolvedUser.id);
        trackEvent('auth_signup_succeeded', { method: 'email', email_verified: false });
        setPassword('');
        setConfirmPassword('');
        setResendCooldown(60);
        setMode('verify-email');
        return;
      }
    } catch (err: any) {
      console.warn('[MobileWelcomeView] api.register failed, trying Supabase signUp fallback:', err.message);
      try {
        const redirectUrl = isNativeApp()
          ? `${getAuthWebUrl()}?return_to=chatpilot://auth&source=app`
          : window.location.origin;

        const { data: supaData, error: supaErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: redirectUrl,
            data: {
              full_name: fullName.trim(),
              phone: phone.trim() || undefined,
            },
          },
        });
        if (supaErr) throw supaErr;

        if (supaData?.session && supaData?.user) {
          const directUser = formatSupabaseUser(supaData.user);
          if (directUser?.id) identifyUser(directUser.id);
          trackEvent('auth_signup_succeeded', { method: 'email', email_verified: true, fallback: 'supabase' });
          await finalizeMobileLogin(
            directUser,
            supaData.session.access_token,
            supaData.session.refresh_token,
            undefined,
            false
          );
          return;
        }

        if (supaData?.user?.id) identifyUser(supaData.user.id);
        trackEvent('auth_signup_succeeded', { method: 'email', email_verified: false, fallback: 'supabase' });
        setPassword('');
        setConfirmPassword('');
        setResendCooldown(60);
        setMode('verify-email');
      } catch (directErr: any) {
        const formatted = formatFriendlyAuthError(directErr?.message || err?.message || 'Registration failed.');
        setError(formatted.message);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email.trim()) {
      setError('Please enter your email address first.');
      return;
    }
    if (resendCooldown > 0) return;

    setResendLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const redirectUrl = isNativeApp()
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
      setResendLoading(false);
    }
  };

  const getRecoveryRedirectUrl = (): string => {
    if (isNativeApp()) {
      return `${getAuthWebUrl()}?return_to=chatpilot://auth&source=app`;
    }
    return window.location.origin;
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    const redirectUrl = getRecoveryRedirectUrl();

    try {
      await api.forgotPassword({ email: email.trim(), redirect_to: redirectUrl });
      setResendCooldown(60);
      setMode('link-sent');
    } catch (err: any) {
      console.warn('[MobileWelcomeView] api.forgotPassword failed, trying Supabase fallback:', err.message);
      try {
        const { error: supaErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: redirectUrl,
        });
        if (supaErr) throw supaErr;
        setResendCooldown(60);
        setMode('link-sent');
      } catch (directErr: any) {
        setError(directErr?.message || err?.message || 'Failed to send password reset link.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendRecoveryLink = async () => {
    if (resendCooldown > 0 || !email.trim()) return;
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    const redirectUrl = getRecoveryRedirectUrl();

    try {
      await api.forgotPassword({ email: email.trim(), redirect_to: redirectUrl });
      setSuccessMsg(`New reset link sent to ${email.trim()}`);
      setResendCooldown(60);
    } catch (err: any) {
      try {
        const { error: supaErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: redirectUrl,
        });
        if (supaErr) throw supaErr;
        setSuccessMsg(`New reset link sent to ${email.trim()}`);
        setResendCooldown(60);
      } catch (directErr: any) {
        setError(directErr?.message || err?.message || 'Failed to resend reset link.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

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
        email: email.trim() || undefined,
        new_password: newPassword,
        access_token: recoveryToken && recoveryToken !== 'verified' ? recoveryToken : undefined,
      });
      if (res.status === 'success') {
        setNewPassword('');
        setConfirmNewPassword('');
        setMode('recovery-success');
        return;
      }
    } catch (err: any) {
      console.warn('[MobileWelcomeView] api.resetPassword failed, trying Supabase updateUser fallback:', err.message);
      try {
        const { error: supaErr } = await supabase.auth.updateUser({ password: newPassword });
        if (supaErr) throw supaErr;
        setNewPassword('');
        setConfirmNewPassword('');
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

  useEffect(() => {
    const handleNativeGoogleToken = async (e: Event) => {
      const detail = (e as CustomEvent)?.detail || {};
      const idToken = detail.idToken as string | undefined;
      const rawNonce = pendingGoogleNonceRef.current || undefined;
      pendingGoogleNonceRef.current = null;

      if (!idToken) {
        setOpeningProvider(null);
        setError('Google sign-in did not return an ID token. Please try again.');
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const { data, error: idTokenErr } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: idToken,
          ...(rawNonce ? { nonce: rawNonce } : {}),
        });
        if (idTokenErr) throw idTokenErr;
        if (data?.user && data?.session) {
          const directUser = formatSupabaseUser(data.user);
          await finalizeMobileLogin(
            directUser,
            data.session.access_token,
            data.session.refresh_token,
            undefined,
            false
          );
          return;
        }
        throw new Error('Google sign-in completed, but no active session was returned.');
      } catch (err: any) {
        const formatted = formatFriendlyAuthError(err?.message || 'Google sign-in failed.');
        setError(formatted.message);
      } finally {
        setLoading(false);
        setOpeningProvider(null);
      }
    };

    const handleNativeGoogleError = (e: Event) => {
      const detail = (e as CustomEvent)?.detail || {};
      pendingGoogleNonceRef.current = null;
      setOpeningProvider(null);
      setLoading(false);
      if (detail.code === 'cancelled') {
        setError('Google sign-in was cancelled.');
      } else {
        setError(detail.message || 'Google sign-in failed.');
      }
    };

    window.addEventListener('chatpilot:native_google_id_token', handleNativeGoogleToken);
    window.addEventListener('chatpilot:native_google_error', handleNativeGoogleError);
    return () => {
      window.removeEventListener('chatpilot:native_google_id_token', handleNativeGoogleToken);
      window.removeEventListener('chatpilot:native_google_error', handleNativeGoogleError);
    };
  }, []);

  const handleNativeGoogleSignIn = async () => {
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);

    // Prevent stale browser relay flags from interfering with native Google sign-in
    try {
      sessionStorage.removeItem('chatpilot_return_to');
      sessionStorage.removeItem('chatpilot_relay_active');
      sessionStorage.removeItem('chatpilot_relay_done');
      localStorage.removeItem('chatpilot_return_to');
      localStorage.removeItem('chatpilot_return_to_ts');
    } catch {}

    const bridge = (window as any).AndroidApp;
    const googleWebClientId = (import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined)?.trim() || '';

    if (bridge && typeof bridge.startNativeGoogleSignIn === 'function') {
      if (!googleWebClientId) {
        setError('Native Google Sign-In requires VITE_GOOGLE_WEB_CLIENT_ID (Google Web OAuth Client ID) to be configured for the Android build.');
        return;
      }

      setOpeningProvider('google');
      try {
        const rawBytes = new Uint8Array(32);
        crypto.getRandomValues(rawBytes);
        const rawNonce = Array.from(rawBytes, (b) => b.toString(16).padStart(2, '0')).join('');
        const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawNonce));
        const hashedNonce = Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
        pendingGoogleNonceRef.current = rawNonce;
        bridge.startNativeGoogleSignIn(googleWebClientId, hashedNonce);
      } catch (e: any) {
        pendingGoogleNonceRef.current = null;
        setOpeningProvider(null);
        setError(e?.message || 'Unable to start native Google Sign-In.');
      }
      return;
    }

    // Fallback for non-Android native wrapper (e.g. desktop)
    handleBrowserClick('google');
  };

  const handleBrowserClick = (provider?: 'google' | 'github') => {
    setError(null);
    setSuccessMsg(null);
    setNeedsEmailVerification(false);
    setOpeningProvider(provider || 'browser');
    onOpenBrowserLogin(provider);
    setTimeout(() => setOpeningProvider(null), 3000);
  };

  const headerSubtitle =
    mode === 'welcome'
      ? 'Personal AI Companion for WhatsApp & Autonomous Intelligence.'
      : mode === 'signin'
        ? 'Sign in to your ChatPilot AI companion.'
        : mode === 'signup'
          ? 'Create your ChatPilot AI account.'
          : mode === 'forgot'
            ? 'Enter your email to receive a password reset link.'
            : mode === 'link-sent'
              ? `Reset link sent to ${email || 'your email'}.`
              : mode === 'reset-password'
                ? 'Choose a strong new password for your account.'
                : mode === 'verify-email'
                  ? 'Verify your email address to activate your account.'
                  : 'Your password has been securely updated.';

  return (
    <div className="min-h-screen w-full bg-[#fbf9f6] text-[#1b1c1a] flex flex-col justify-between p-5 sm:p-6 relative overflow-x-hidden overflow-y-auto select-none">
      {/* Background Decorative Ambient Gradients */}
      <div className="absolute -top-32 -right-32 w-80 h-80 rounded-full bg-[#ac3400]/10 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -left-32 w-80 h-80 rounded-full bg-[#1b1c1a]/5 blur-3xl pointer-events-none" />

      {/* Top Bar with Discreet Health Dots */}
      <div className="flex items-center justify-between z-10 pt-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-[#1b1c1a] text-white flex items-center justify-center shadow-sm">
            <Bot className="w-4 h-4 text-[#ffb59d]" />
          </div>
          <span className="font-serif font-bold text-sm tracking-tight text-[#1b1c1a]">
            ChatPilot AI
          </span>
        </div>
        <SecretIndicator compact />
      </div>

      {/* Center Content */}
      <div className="flex-1 flex flex-col items-center justify-center text-center max-w-sm mx-auto my-auto z-10 py-5 w-full">
        {/* Brand Emblem */}
        <div className="relative mb-4">
          <div className="w-16 h-16 rounded-3xl bg-gradient-to-tr from-[#1b1c1a] via-[#2c2320] to-[#ac3400] text-white flex items-center justify-center shadow-xl shadow-[#ac3400]/15 ring-1 ring-white/40">
            <Sparkles className="w-8 h-8 text-[#ffd5c8] animate-pulse" />
          </div>
          <div className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-emerald-500 border-2 border-[#fbf9f6] flex items-center justify-center shadow-xs">
            <ShieldCheck className="w-3 h-3 text-white" />
          </div>
        </div>

        {/* Title */}
        <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#1b1c1a] mb-1 leading-tight">
          {mode === 'reset-password' ? (
            'Reset Password'
          ) : mode === 'verify-email' ? (
            'Verify Your Email'
          ) : (
            <>
              Welcome to <span className="text-[#ac3400]">ChatPilot AI</span>
            </>
          )}
        </h1>
        <p className="font-serif text-xs text-[#46464b] leading-relaxed mb-5 px-2">
          {headerSubtitle}
        </p>

        {/* Global Error / Success Banners */}
        {error && (
          <div className="w-full mb-3 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 text-left font-sans space-y-2 animate-in fade-in duration-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            {needsEmailVerification && email.trim() && (
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={resendLoading || resendCooldown > 0}
                className="w-full py-1.5 px-3 rounded-lg bg-white border border-rose-300 text-rose-800 font-semibold text-[11px] hover:bg-rose-100/60 transition flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <Send className="w-3 h-3" />
                <span>
                  {resendLoading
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
          <div className="w-full mb-3 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 text-left font-sans flex items-start gap-2 animate-in fade-in duration-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* ==================== WELCOME OVERVIEW ==================== */}
        {mode === 'welcome' && (
          <div className="w-full space-y-3 animate-in fade-in duration-200">
            {/* Existing User — Sign In */}
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="w-full py-3.5 px-5 rounded-2xl bg-[#1b1c1a] hover:bg-[#2c2d2a] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition group"
            >
              <span>Sign In (Existing User)</span>
              <ArrowRight className="w-4 h-4 text-[#ffd5c8] group-hover:translate-x-1 transition-transform" />
            </button>

            {/* New User — Create Account */}
            <button
              type="button"
              onClick={() => switchMode('signup')}
              className="w-full py-3.5 px-5 rounded-2xl bg-[#ac3400] hover:bg-[#8f2b00] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition"
            >
              <span>Create Account (New User)</span>
              <ArrowRight className="w-4 h-4 text-white" />
            </button>

            <div className="relative flex items-center justify-center py-1">
              <div className="border-t border-[#e3dad1] w-full" />
              <span className="bg-[#fbf9f6] px-3 text-[10px] font-mono text-[#76777c] uppercase tracking-wider relative">
                or continue with
              </span>
            </div>

            {/* Continue with Google (Native Android Credential Manager) */}
            <button
              type="button"
              onClick={handleNativeGoogleSignIn}
              disabled={Boolean(openingProvider) || loading}
              className="w-full py-3 px-4 rounded-2xl bg-white border border-[#c6c6cb] hover:bg-[#f5f3f0] active:scale-[0.98] text-[#1b1c1a] font-serif text-xs font-semibold shadow-2xs flex items-center justify-center gap-2.5 transition disabled:opacity-60"
            >
              {openingProvider === 'google' ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-[#ac3400]" />
                  <span>Selecting Google Account...</span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                  </svg>
                  <span>Continue with Google</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[#76777c] ml-auto" />
                </>
              )}
            </button>

            {isWaitingForCallback && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 text-xs font-mono animate-in fade-in duration-300">
                <p className="flex items-center justify-center gap-1.5 font-bold mb-0.5">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-600" />
                  Awaiting browser authentication...
                </p>
                <p className="text-[10px] text-amber-700/90">
                  Complete sign-in in Chrome and you will automatically return here.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ==================== SIGN IN (EXISTING USER) ==================== */}
        {mode === 'signin' && (
          <form onSubmit={handleSignIn} className="w-full space-y-3 text-left animate-in fade-in duration-200">
            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Account Email
              </label>
              <div className="relative flex items-center">
                <Mail className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full pl-10 pr-3 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="text-[11px] font-semibold text-[#ac3400] hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative flex items-center">
                <KeyRound className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-10 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 text-[#76777c] hover:text-[#1b1c1a] p-1"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 rounded-xl bg-[#ac3400] hover:bg-[#8f2b00] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-white" />
                  <span>Signing In...</span>
                </>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </>
              )}
            </button>

            <div className="flex items-center justify-between pt-1 text-[11px]">
              <button
                type="button"
                onClick={() => switchMode('welcome')}
                className="font-mono text-[#76777c] hover:text-[#1b1c1a]"
              >
                ← Back
              </button>
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className="font-semibold text-[#ac3400] hover:underline"
              >
                New user? Create Account
              </button>
            </div>
          </form>
        )}

        {/* ==================== SIGN UP (NEW USER) ==================== */}
        {mode === 'signup' && (
          <form onSubmit={handleSignUp} className="w-full space-y-2.5 text-left animate-in fade-in duration-200">
            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Full Name
              </label>
              <div className="relative flex items-center">
                <User className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full pl-10 pr-3 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Email Address
              </label>
              <div className="relative flex items-center">
                <Mail className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full pl-10 pr-3 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                WhatsApp Number (Optional)
              </label>
              <div className="relative flex items-center">
                <Phone className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+1 555 000 0000"
                  className="w-full pl-10 pr-3 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Password
              </label>
              <div className="relative flex items-center">
                <KeyRound className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 6 characters"
                  className="w-full pl-10 pr-10 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 text-[#76777c] hover:text-[#1b1c1a] p-1"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Confirm Password
              </label>
              <div className="relative flex items-center">
                <KeyRound className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type={showConfirmPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full pl-10 pr-10 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-3 text-[#76777c] hover:text-[#1b1c1a] p-1"
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 rounded-xl bg-[#ac3400] hover:bg-[#8f2b00] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition disabled:opacity-60 mt-1"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-white" />
                  <span>Creating Account...</span>
                </>
              ) : (
                <>
                  <span>Create Account</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </>
              )}
            </button>

            <div className="flex items-center justify-between pt-1 text-[11px]">
              <button
                type="button"
                onClick={() => switchMode('welcome')}
                className="font-mono text-[#76777c] hover:text-[#1b1c1a]"
              >
                ← Back
              </button>
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="font-semibold text-[#ac3400] hover:underline"
              >
                Already have an account? Sign In
              </button>
            </div>
          </form>
        )}

        {/* ==================== FORGOT PASSWORD ==================== */}
        {mode === 'forgot' && (
          <form onSubmit={handleForgotPassword} className="w-full space-y-3 text-left animate-in fade-in duration-200">
            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Registered Email
              </label>
              <div className="relative flex items-center">
                <Mail className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full pl-10 pr-3 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 rounded-xl bg-[#ac3400] hover:bg-[#8f2b00] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-white" />
                  <span>Sending Reset Link...</span>
                </>
              ) : (
                <>
                  <span>Send Reset Link</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="w-full py-2 text-center font-mono text-[11px] text-[#76777c] hover:text-[#1b1c1a]"
            >
              ← Back to Sign In
            </button>
          </form>
        )}

        {/* ==================== RESET LINK SENT ==================== */}
        {mode === 'link-sent' && (
          <div className="w-full space-y-4 text-center animate-in fade-in duration-200">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#fff2ed] border border-[#fbd4c6] flex items-center justify-center">
              <Mail className="w-7 h-7 text-[#ac3400]" />
            </div>
            <p className="text-xs text-[#46464b] leading-relaxed">
              Tap the recovery link sent to <strong className="text-[#1b1c1a] font-mono">{email}</strong> to reset your password and return to ChatPilot AI.
            </p>
            <div className="p-3 bg-white border border-[#e3dad1] rounded-xl flex items-center justify-between text-xs">
              <span className="text-[#5e5f63]">Didn't receive it?</span>
              {resendCooldown > 0 ? (
                <span className="font-mono text-[#ac3400] font-bold">Resend in {resendCooldown}s</span>
              ) : (
                <button
                  type="button"
                  onClick={handleResendRecoveryLink}
                  disabled={loading}
                  className="text-[#ac3400] font-bold hover:underline"
                >
                  Resend Link
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="w-full py-2 text-center font-mono text-[11px] text-[#76777c] hover:text-[#1b1c1a]"
            >
              ← Back to Sign In
            </button>
          </div>
        )}

        {/* ==================== VERIFY EMAIL ==================== */}
        {mode === 'verify-email' && (
          <div className="w-full space-y-4 text-center animate-in fade-in duration-200">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#fff2ed] border border-[#fbd4c6] flex items-center justify-center">
              <Mail className="w-7 h-7 text-[#ac3400]" />
            </div>
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 font-mono text-[10px] font-bold uppercase">
                Verification Pending
              </div>
              <p className="text-xs text-[#46464b] leading-relaxed pt-1">
                We sent a verification link to <strong className="text-[#1b1c1a] font-mono">{email}</strong>. Please confirm your email to sign in.
              </p>
            </div>
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={resendLoading || resendCooldown > 0}
              className="w-full py-3 px-4 rounded-xl bg-white border border-[#c6c6cb] hover:bg-[#f5f3f0] text-[#1b1c1a] font-serif text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5 text-[#ac3400]" />
              <span>
                {resendLoading
                  ? 'Sending Verification...'
                  : resendCooldown > 0
                    ? `Resend Verification (${resendCooldown}s)`
                    : 'Resend Verification Email'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="w-full py-2.5 px-4 rounded-xl bg-[#1b1c1a] text-white font-serif text-xs font-bold"
            >
              Back to Sign In
            </button>
          </div>
        )}

        {/* ==================== RESET PASSWORD ==================== */}
        {mode === 'reset-password' && (
          <form onSubmit={handleResetPassword} className="w-full space-y-3 text-left animate-in fade-in duration-200">
            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                New Password
              </label>
              <div className="relative flex items-center">
                <KeyRound className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (min 6 chars)"
                  className="w-full pl-10 pr-10 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword(!showNewPassword)}
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  className="absolute right-3 text-[#76777c] hover:text-[#1b1c1a] p-1"
                >
                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-mono text-[10px] text-[#76777c] uppercase font-bold tracking-wider">
                Confirm New Password
              </label>
              <div className="relative flex items-center">
                <KeyRound className="w-4 h-4 text-[#76777c] absolute left-3.5 pointer-events-none" />
                <input
                  type={showConfirmNewPassword ? 'text' : 'password'}
                  required
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full pl-10 pr-10 py-2.5 bg-white border border-[#c6c6cb] rounded-xl text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmNewPassword(!showConfirmNewPassword)}
                  aria-label={showConfirmNewPassword ? 'Hide confirm new password' : 'Show confirm new password'}
                  className="absolute right-3 text-[#76777c] hover:text-[#1b1c1a] p-1"
                >
                  {showConfirmNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 rounded-xl bg-[#ac3400] hover:bg-[#8f2b00] active:scale-[0.98] text-white font-serif text-sm font-bold shadow-md flex items-center justify-center gap-2 transition disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-white" />
                  <span>Updating Password...</span>
                </>
              ) : (
                <>
                  <span>Update Password</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </>
              )}
            </button>
          </form>
        )}

        {/* ==================== RECOVERY SUCCESS ==================== */}
        {mode === 'recovery-success' && (
          <div className="w-full space-y-4 text-center animate-in fade-in duration-200">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-emerald-600" />
            </div>
            <p className="text-xs text-[#46464b] leading-relaxed">
              Your password has been updated. You can now sign in with your new credentials.
            </p>
            <button
              type="button"
              onClick={() => {
                switchMode('signin');
                setSuccessMsg('Password updated. Please sign in with your new password.');
              }}
              className="w-full py-3.5 px-4 rounded-xl bg-[#1b1c1a] hover:bg-[#2c2d2a] text-white font-serif text-sm font-bold shadow-md transition"
            >
              Sign In Now
            </button>
          </div>
        )}
      </div>

      {/* Bottom Footer & Security Message */}
      <div className="text-center z-10 space-y-2 pb-1 max-w-xs mx-auto">
        <p className="font-mono text-[10px] text-[#76777c] flex items-center justify-center gap-1.5 leading-normal">
          <Lock className="w-3 h-3 text-emerald-600 shrink-0" />
          <span>Connected to Supabase Cloud & Render Backend.</span>
        </p>
      </div>
    </div>
  );
};
