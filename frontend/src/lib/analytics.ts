type PostHogClient = {
  init: (token: string, options: Record<string, unknown>) => void;
  capture: (event: string, properties?: Record<string, unknown>) => void;
  identify: (distinctId: string) => void;
  reset: () => void;
  push: (args: unknown[]) => number;
  _i?: unknown[][];
  people?: { push?: (args: unknown[]) => number; [key: string]: unknown };
  __SV?: number;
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

  // PostHog's queue bootstrap preserves calls made before its SDK script loads.
  const posthog = (window.posthog = window.posthog || ([] as unknown as PostHogClient));
  if (posthog.__SV) return;

  const stub = posthog;
  stub._i = stub._i || [];
  stub.people = stub.people || ([] as unknown as NonNullable<PostHogClient['people']>);

  const queueMethod = (target: PostHogClient | NonNullable<PostHogClient['people']>, method: string) => {
    (target as Record<string, unknown>)[method] = (...args: unknown[]) => {
      target.push([method, ...args]);
    };
  };
  ['capture', 'identify', 'reset'].forEach((method) => queueMethod(stub, method));
  queueMethod(stub.people, 'set');
  queueMethod(stub.people, 'set_once');
  queueMethod(stub.people, 'increment');
  queueMethod(stub.people, 'append');
  queueMethod(stub.people, 'union');

  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  const assetsHost = API_HOST.replace('.i.posthog.com', '-assets.i.posthog.com');
  script.src = `${assetsHost}/static/array.js`;
  script.onerror = () => console.warn('[Analytics] PostHog SDK could not be loaded.');

  stub._i.push([TOKEN, {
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
