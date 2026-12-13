import posthog from 'posthog-js';

export type AnalyticsEnvironment = 'production' | 'preview' | 'development';
export type AnalyticsPlatform = 'android' | 'windows' | 'web';

const DEFAULT_POSTHOG_HOST = 'https://eu.i.posthog.com';

const SENSITIVE_KEY_PATTERN =
  /(message|prompt|reply|draft_text|phone|token|password|secret|api_key|apikey|email|content|body|transcript|file_name|filename)/i;

let initialized = false;
let lastIdentifiedUserId: string | null = null;

function detectEnvironment(): AnalyticsEnvironment {
  const explicit = (import.meta.env.VITE_APP_ENV || '').toLowerCase().trim();
  if (explicit === 'production' || explicit === 'preview' || explicit === 'development') {
    return explicit;
  }

  if (import.meta.env.DEV || import.meta.env.MODE === 'development') {
    return 'development';
  }

  if (import.meta.env.MODE === 'preview') {
    return 'preview';
  }

  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'development';
    }
    if (host.includes('-git-') || host.includes('preview')) {
      return 'preview';
    }
  }

  return 'production';
}

function detectPlatform(): AnalyticsPlatform {
  if (typeof window === 'undefined') {
    return 'web';
  }

  const win = window as any;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isTauri =
    Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__) ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost';

  if (Boolean(win.AndroidApp) || ua.includes('Android')) {
    return 'android';
  }

  if (isTauri) {
    return 'windows';
  }

  return 'web';
}

function sanitizeProperties(props?: Record<string, unknown>): Record<string, unknown> {
  if (!props || typeof props !== 'object') {
    return {};
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (value === undefined) {
      continue;
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      sanitized[key] = sanitizeProperties(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function getSuperProperties(): Record<string, string> {
  return {
    product: 'chatpilot_ai',
    environment: detectEnvironment(),
    platform: detectPlatform(),
  };
}

export function initAnalytics(): void {
  if (initialized || typeof window === 'undefined') {
    return;
  }

  const token = (import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN || '').trim();
  if (!token) {
    return;
  }

  const host = (import.meta.env.VITE_PUBLIC_POSTHOG_HOST || DEFAULT_POSTHOG_HOST).trim() || DEFAULT_POSTHOG_HOST;

  posthog.init(token, {
    api_host: host,
    autocapture: false,
    disable_session_recording: true,
    capture_pageview: false,
    capture_pageleave: false,
    person_profiles: 'identified_only',
    persistence: 'localStorage+cookie',
  });

  posthog.register(getSuperProperties());
  initialized = true;
}

export function identifyUser(userId?: string | null): void {
  if (!initialized || !userId) {
    return;
  }
  if (lastIdentifiedUserId === userId) {
    return;
  }
  lastIdentifiedUserId = userId;
  posthog.identify(userId);
}

export function resetAnalytics(): void {
  lastIdentifiedUserId = null;
  if (!initialized) {
    return;
  }
  posthog.reset();
  posthog.register(getSuperProperties());
}

export function getAnalyticsDistinctId(): string | undefined {
  if (!initialized) {
    return undefined;
  }
  try {
    return posthog.get_distinct_id() || undefined;
  } catch {
    return undefined;
  }
}

export function trackPageView(tabOrPath: string): void {
  if (!initialized) {
    return;
  }
  const cleanTab = String(tabOrPath || 'unknown').replace(/[^a-zA-Z0-9/_-]/g, '');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  posthog.capture('$pageview', {
    ...getSuperProperties(),
    tab_id: cleanTab,
    $current_url: origin ? `${origin}/${cleanTab.replace(/^\/+/, '')}` : `/${cleanTab.replace(/^\/+/, '')}`,
  });
}

export function trackEvent(name: string, props?: Record<string, unknown>): void {
  if (!initialized || !name) {
    return;
  }
  posthog.capture(name, {
    ...getSuperProperties(),
    ...sanitizeProperties(props),
  });
}

export function sanitizeAuthErrorCode(rawError?: string): string {
  const lower = (rawError || '').toLowerCase();
  if (!lower) return 'unknown_error';
  if (lower.includes('email not confirmed') || lower.includes('unverified') || lower.includes('confirm your email')) {
    return 'email_not_confirmed';
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return 'invalid_credentials';
  }
  if (lower.includes('access_denied') || lower.includes('cancel') || lower.includes('user denied')) {
    return 'access_denied';
  }
  if (lower.includes('expired') || lower.includes('invalid_grant') || lower.includes('otp_expired')) {
    return 'session_expired';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('429')) {
    return 'rate_limited';
  }
  if (lower.includes('network') || lower.includes('failed to fetch') || lower.includes('timeout')) {
    return 'network_error';
  }
  if (lower.includes('conflict') || lower.includes('active device')) {
    return 'device_conflict';
  }
  return 'auth_failed';
}
