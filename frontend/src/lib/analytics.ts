type PostHogClient = {
  init: (token: string, options: Record<string, unknown>) => void;
  capture: (event: string, properties?: Record<string, unknown>) => void;
  identify: (distinctId: string) => void;
  reset: () => void;
  _i?: unknown[][];
  people?: { [key: string]: unknown };
  __SV?: number;
  toString?: (verbose?: boolean) => string;
  [key: string]: unknown;
};

declare global {
  interface Window {
    posthog?: PostHogClient;
  }
}

const TOKEN = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined;
const API_HOST = import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined;
let initialized = false;

export function initializeAnalytics() {
  if (initialized || !TOKEN || !API_HOST || typeof window === 'undefined') return;

  // PostHog's official queue bootstrap: calls made before array.js loads are
  // queued and replayed by the SDK instead of being lost.
  const posthog = (window.posthog = window.posthog || ({} as PostHogClient));
  if (posthog.__SV) return;

  const stub = posthog as PostHogClient & { push: (args: unknown[]) => void };
  stub._i = stub._i || [];
  stub.people = stub.people || {};
  stub.toString = () => 'posthog (stub)';
  (stub.people as { toString?: () => string }).toString = () => 'posthog.people (stub)';

  const queueMethod = (method: string) => {
    (stub as unknown as Record<string, (...args: unknown[]) => void>)[method] = (...args) => {
      stub._i!.push([method, ...args]);
    };
  };
  ['capture', 'identify', 'reset'].forEach(queueMethod);

  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  const assetsHost = API_HOST.replace('.i.posthog.com', '-assets.i.posthog.com');
  script.src = `${assetsHost}/static/array.js`;
  script.onerror = () => console.warn('[Analytics] PostHog SDK could not be loaded.');

  // Queue the init call in the same format consumed by PostHog's loader.
  stub._i.push(['init', TOKEN, {
    api_host: API_HOST,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_session_recording: true,
    person_profiles: 'identified_only',
  }]);
  stub.__SV = 1;
  document.head.appendChild(script);
  initialized = true;
}

export function track(event: string, properties: Record<string, unknown> = {}) {
  if (!initialized || !window.posthog) return;
  window.posthog.capture(event, { ...properties, product: 'chatpilot_ai' });
}

export function capturePageview(view: string) {
  if (!initialized) return;
  const safeUrl = window.location.origin + window.location.pathname;
  track('$pageview', {
    $current_url: safeUrl,
    $pathname: window.location.pathname,
    view,
  });
}

export function identifyUser(userId: string) {
  if (!initialized || !userId || !window.posthog) return;
  window.posthog.identify(userId);
}

export function resetAnalytics() {
  if (!initialized || !window.posthog) return;
  window.posthog.reset();
}
