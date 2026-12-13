type PostHogClient = {
  init: (token: string, options: Record<string, unknown>) => void;
  capture: (event: string, properties?: Record<string, unknown>) => void;
  identify: (distinctId: string) => void;
  reset: () => void;
};

declare global {
  interface Window {
    posthog?: PostHogClient;
  }
}

const TOKEN = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined;
const API_HOST = (import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined) || 'https://eu.i.posthog.com';
const queue: Array<(client: PostHogClient) => void> = [];
let initialized = false;
let loading = false;

function flush(client: PostHogClient) {
  while (queue.length) queue.shift()?.(client);
}

function enqueue(action: (client: PostHogClient) => void) {
  if (window.posthog && initialized) {
    action(window.posthog);
  } else {
    queue.push(action);
    initializeAnalytics();
  }
}

export function initializeAnalytics() {
  if (initialized || loading || !TOKEN || typeof window === 'undefined') return;
  loading = true;

  const script = document.createElement('script');
  script.src = `${API_HOST}/static/array.js`;
  script.async = true;
  script.onload = () => {
    if (!window.posthog) {
      loading = false;
      return;
    }
    window.posthog.init(TOKEN, {
      api_host: API_HOST,
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      person_profiles: 'identified_only',
    });
    initialized = true;
    loading = false;
    flush(window.posthog);
  };
  script.onerror = () => {
    loading = false;
    console.warn('[Analytics] PostHog could not be loaded.');
  };
  document.head.appendChild(script);
}

export function track(event: string, properties: Record<string, unknown> = {}) {
  enqueue((client) => client.capture(event, { product: 'chatpilot_ai', ...properties }));
}

export function capturePageview(view: string) {
  const safeUrl = window.location.origin + window.location.pathname;
  track('$pageview', {
    $current_url: safeUrl,
    $pathname: window.location.pathname,
    product: 'chatpilot_ai',
    view,
  });
}

export function identifyUser(userId: string) {
  if (!userId) return;
  enqueue((client) => client.identify(userId));
}

export function resetAnalytics() {
  enqueue((client) => client.reset());
}
