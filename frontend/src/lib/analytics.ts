import posthog from 'posthog-js';

const TOKEN = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined;
const API_HOST = import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined;

export const analyticsEnabled = Boolean(TOKEN && API_HOST);

export function initializeAnalytics() {
  if (typeof window === 'undefined' || !analyticsEnabled || posthog.__loaded) return;

  posthog.init(TOKEN!, {
    api_host: API_HOST!,
    defaults: '2026-08-30',
    // This is a single-page app. The SDK owns URL-based pageviews; workspace
    // tabs are tracked separately as product events in App.tsx.
    capture_pageview: 'history_change',
    capture_pageleave: true,
    autocapture: false,
    capture_performance: { web_vitals: true },
    capture_exceptions: false,
    tracing_headers: ['chatpilot-backend-5js6.onrender.com', 'localhost', '127.0.0.1'],
    // ChatPilot handles private WhatsApp content. Do not record the DOM.
    disable_session_recording: true,
    mask_all_text: true,
    mask_all_element_attributes: true,
    person_profiles: 'identified_only',
  });
}

export function track(event: string, properties: Record<string, unknown> = {}) {
  if (!analyticsEnabled || !posthog.__loaded) return;
  posthog.capture(event, { ...properties, product: 'chatpilot_ai' });
}

export function identifyUser(userId: string) {
  if (!analyticsEnabled || !posthog.__loaded || !userId) return;
  posthog.identify(userId);
}

export function resetAnalytics() {
  if (!analyticsEnabled || !posthog.__loaded) return;
  posthog.reset();
}
