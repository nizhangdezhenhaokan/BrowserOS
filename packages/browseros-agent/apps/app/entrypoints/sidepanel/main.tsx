import React from 'react'
import ReactDOM from 'react-dom/client'
import '@/styles/global.css'
import './sidepanel.css'
import { ThemeProvider } from '@/components/theme-provider.tsx'
import { Toaster } from '@/components/ui/sonner'
import { AnalyticsProvider } from '@/lib/analytics/AnalyticsProvider'
import { AuthProvider } from '@/lib/auth/AuthProvider'
import { QueryProvider } from '@/lib/graphql/QueryProvider'
import { sentryRootErrorHandler } from '@/lib/sentry/sentryRootErrorHandler'
import { getRecorderTab } from '@/modules/skill-recorder/browser-tab'

const $root = document.getElementById('root')

async function loadPanel() {
  const target = new URLSearchParams(window.location.search).get('tabId')
  const recorderTab =
    target && /^\d+$/.test(target)
      ? await getRecorderTab(Number(target)).catch(() => undefined)
      : undefined
  if (recorderTab) {
    document.title = '技能记录器'
    const { BrowserRecorderPanel } = await import(
      '@/screens/skill-recorder/BrowserRecorderPanel'
    )
    return <BrowserRecorderPanel {...recorderTab} tabId={Number(target)} />
  }
  const { App } = await import('./App')
  return <App />
}

async function mount(root: HTMLElement) {
  const panel = await loadPanel()
  ReactDOM.createRoot(root, sentryRootErrorHandler).render(
    <React.StrictMode>
      <AuthProvider>
        <QueryProvider>
          <AnalyticsProvider>
            <ThemeProvider>
              {panel}
              <Toaster />
            </ThemeProvider>
          </AnalyticsProvider>
        </QueryProvider>
      </AuthProvider>
    </React.StrictMode>,
  )
}

if ($root) void mount($root)
