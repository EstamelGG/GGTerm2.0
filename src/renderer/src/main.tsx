import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/app.css'
import { App } from './App'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { installGlobalImeGuard } from './utils/ime-submit-guard'
import { I18nextProvider } from 'react-i18next'
import { i18n } from './i18n'
import { setLanguage } from '@shared/i18n'

installGlobalImeGuard()

try {
  const params = new URLSearchParams(window.location.search)
  const cached = JSON.parse(window.localStorage.getItem('ggterm:appearance-cache') ?? 'null') as
    | { language?: unknown }
    | null
  setLanguage(params.get('language') ?? cached?.language)
} catch {
  // Keep the default language when storage is unavailable.
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </I18nextProvider>
  </StrictMode>
)
