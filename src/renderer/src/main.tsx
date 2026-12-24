import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/app.css'
import { App } from './App'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { installGlobalImeGuard } from './utils/ime-submit-guard'

installGlobalImeGuard()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
)
