import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ThemeProvider } from './lib/theme.tsx'
import { PostHogProvider } from '@posthog/react'
import posthog from 'posthog-js'
import { analyticsEnabled, initializeAnalytics } from './lib/analytics'

if (!analyticsEnabled && import.meta.env.DEV) {
  throw new Error('VITE_PUBLIC_POSTHOG_PROJECT_TOKEN and VITE_PUBLIC_POSTHOG_HOST variables required by PostHog are missing or un-configured, this causes events to be silently missed. This error stops appearing once both variables are configured')
}

initializeAnalytics()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      {analyticsEnabled ? (
        <PostHogProvider client={posthog}>
          <App />
        </PostHogProvider>
      ) : (
        <App />
      )}
    </ThemeProvider>
  </StrictMode>,
)
