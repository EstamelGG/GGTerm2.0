import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { HostRecord } from '@shared/types'
import { getBridge } from '../state/bridge'
import { formatBrowserTabTitle, normalizeBrowserUrl } from '../utils/browser-url'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  GlobeIcon,
  RefreshIcon
} from './Icons'

interface BrowserPaneProps {
  tabId: string
  url?: string
  isActive?: boolean
  sessionHosts: HostRecord[]
  onNavigate: (url: string, title: string) => void
}

interface WebviewElement extends HTMLElement {
  loadURL: (url: string) => Promise<void>
  reload: () => void
  getURL: () => string
  getWebContentsId: () => number
  canGoBack: () => boolean
  goBack: () => void
  canGoForward: () => boolean
  goForward: () => void
  isLoading: () => boolean
}

interface WebviewEvent extends Event {
  url?: string
  title?: string
  isMainFrame?: boolean
  errorCode?: number
  errorDescription?: string
  validatedURL?: string
}

export function BrowserPane({
  tabId,
  url,
  isActive = true,
  sessionHosts,
  onNavigate
}: BrowserPaneProps) {
  const bridge = useMemo(() => getBridge(), [])
  const isElectronRuntime = bridge.getPlatform() !== 'web'
  const normalizedUrl = useMemo(() => {
    const raw = url?.trim() ?? ''
    if (raw === 'about:blank') return raw
    return normalizeBrowserUrl(raw)
  }, [url])
  const hasUrl = Boolean(normalizedUrl)

  const [addressInput, setAddressInput] = useState(url ?? '')
  const [currentUrl, setCurrentUrl] = useState(normalizedUrl ?? '')
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const containerRef = useRef<HTMLDivElement>(null)
  const webviewRef = useRef<WebviewElement | null>(null)
  const desiredUrlRef = useRef(normalizedUrl ?? '')
  const currentUrlRef = useRef(normalizedUrl ?? '')
  const onNavigateRef = useRef(onNavigate)
  const registeredRef = useRef(false)
  const isActiveRef = useRef(isActive)
  desiredUrlRef.current = normalizedUrl ?? ''
  onNavigateRef.current = onNavigate
  isActiveRef.current = isActive

  useEffect(() => {
    if (!isElectronRuntime || !isActive || !registeredRef.current) return
    bridge.activateBrowserView(tabId)
  }, [bridge, isActive, isElectronRuntime, tabId])

  useEffect(() => {
    if (normalizedUrl) {
      setAddressInput(normalizedUrl)
      setCurrentUrl(normalizedUrl)
    } else {
      setAddressInput('')
      setCurrentUrl('')
      setLoadError(null)
      setIsLoading(false)
    }
  }, [normalizedUrl])

  useEffect(() => {
    if (!isElectronRuntime || !hasUrl) return
    const container = containerRef.current
    if (!container) return

    let disposed = false
    let registered = false
    let registering = false
    const initialUrl = normalizeBrowserUrl(desiredUrlRef.current) ?? desiredUrlRef.current
    if (!initialUrl) return

    currentUrlRef.current = initialUrl
    const webview = document.createElement('webview') as unknown as WebviewElement
    webview.className = 'h-full w-full border-0 bg-white'
    webview.setAttribute('partition', 'persist:ggterm-browser')
    webview.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no')
    webview.setAttribute('allowpopups', '')
    webview.setAttribute('src', initialUrl)

    let registerPollTimer: number | null = null
    const stopRegisterPoll = () => {
      if (registerPollTimer !== null) {
        window.clearInterval(registerPollTimer)
        registerPollTimer = null
      }
    }

    const tryRegisterView = () => {
      if (disposed || registered || registering) return
      let webContentsId: number
      try {
        webContentsId = webview.getWebContentsId()
      } catch {
        return
      }
      if (!Number.isFinite(webContentsId) || webContentsId <= 0) return
      registering = true
      void bridge
        .registerBrowserView({ tabId, webContentsId })
        .then((result) => {
          registering = false
          if (disposed) return
          if (result.ok) {
            registered = true
            registeredRef.current = true
            stopRegisterPoll()
            if (isActiveRef.current) {
              bridge.activateBrowserView(tabId)
            }
          } else {
            setLoadError(result.error ?? '内嵌浏览器视图注册失败')
          }
        })
        .catch((error) => {
          registering = false
          if (!disposed) {
            setLoadError(error instanceof Error ? error.message : '内嵌浏览器视图注册失败')
          }
        })
    }

    const syncHistoryState = () => {
      if (disposed) return
      try {
        setCanGoBack(webview.canGoBack())
        setCanGoForward(webview.canGoForward())
      } catch {
        setCanGoBack(false)
        setCanGoForward(false)
      }
    }

    const updateFromNavigation = (nextUrl?: string) => {
      if (disposed) return
      let resolved = nextUrl
      if (!resolved) {
        try {
          resolved = webview.getURL()
        } catch {
          resolved = undefined
        }
      }
      if (!resolved) return
      currentUrlRef.current = resolved
      setCurrentUrl(resolved)
      setAddressInput(resolved)
      syncHistoryState()
      if (resolved !== 'about:blank') {
        onNavigateRef.current(resolved, formatBrowserTabTitle(resolved))
      }
    }

    const handleNavigate = (event: Event) => {
      setLoadError(null)
      updateFromNavigation((event as WebviewEvent).url)
    }

    const handleNavigateInPage = (event: Event) => {
      const detail = event as WebviewEvent
      if (detail.isMainFrame === false) return
      updateFromNavigation(detail.url)
    }

    const handleTitleUpdated = (event: Event) => {
      if (disposed) return
      const title = (event as WebviewEvent).title?.trim()
      if (!title) return
      const pageUrl = currentUrlRef.current
      if (pageUrl) {
        onNavigateRef.current(pageUrl, title)
      }
    }

    const handleStartLoading = () => {
      if (disposed) return
      tryRegisterView()
      setIsLoading(true)
      setLoadError(null)
    }

    const handleStopLoading = () => {
      if (disposed) return
      setIsLoading(false)
      syncHistoryState()
    }

    const handleFailLoad = (event: Event) => {
      const detail = event as WebviewEvent
      if (detail.isMainFrame === false || detail.errorCode === -3) return
      setIsLoading(false)
      setLoadError(
        detail.errorDescription
          ? `页面加载失败：${detail.errorDescription}`
          : `页面加载失败（错误 ${detail.errorCode ?? '未知'}）`
      )
    }

    const handleDomReady = () => {
      if (disposed) return
      tryRegisterView()
      syncHistoryState()

      const desired = normalizeBrowserUrl(desiredUrlRef.current)
      let loaded = ''
      try {
        loaded = webview.getURL()
      } catch {
        loaded = ''
      }
      if (desired && desired !== 'about:blank' && (!loaded || loaded === 'about:blank')) {
        currentUrlRef.current = desired
        void webview.loadURL(desired).catch((error) => {
          if (!disposed) {
            const msg = error instanceof Error ? error.message : String(error)
            if (!/ERR_ABORTED|-3/.test(msg)) {
              setLoadError(msg || '页面加载失败')
            }
          }
        })
      }
    }

    webview.addEventListener('dom-ready', handleDomReady)
    webview.addEventListener('did-start-loading', handleStartLoading)
    webview.addEventListener('did-stop-loading', handleStopLoading)
    webview.addEventListener('did-navigate', handleNavigate)
    webview.addEventListener('did-navigate-in-page', handleNavigateInPage)
    webview.addEventListener('page-title-updated', handleTitleUpdated)
    webview.addEventListener('did-fail-load', handleFailLoad)

    container.replaceChildren(webview)
    webviewRef.current = webview

    // Register guest webContents as soon as Electron attaches it, without waiting for remote dom-ready.
    let pollAttempts = 0
    tryRegisterView()
    registerPollTimer = window.setInterval(() => {
      pollAttempts += 1
      tryRegisterView()
      if (registered || pollAttempts >= 60) {
        stopRegisterPoll()
      }
    }, 80)

    return () => {
      disposed = true
      stopRegisterPoll()
      webview.removeEventListener('dom-ready', handleDomReady)
      webview.removeEventListener('did-start-loading', handleStartLoading)
      webview.removeEventListener('did-stop-loading', handleStopLoading)
      webview.removeEventListener('did-navigate', handleNavigate)
      webview.removeEventListener('did-navigate-in-page', handleNavigateInPage)
      webview.removeEventListener('page-title-updated', handleTitleUpdated)
      webview.removeEventListener('did-fail-load', handleFailLoad)
      if (registered || webviewRef.current === webview) {
        registeredRef.current = false
        bridge.unregisterBrowserView(tabId)
      }
      webview.remove()
      if (webviewRef.current === webview) {
        webviewRef.current = null
      }
    }
  }, [bridge, hasUrl, isElectronRuntime, tabId])

  useEffect(() => {
    if (!isElectronRuntime || !normalizedUrl) return
    const webview = webviewRef.current
    if (!webview) return
    if (normalizedUrl === currentUrlRef.current) return
    currentUrlRef.current = normalizedUrl
    setLoadError(null)
    void webview.loadURL(normalizedUrl).catch((error) => {
      setLoadError(error instanceof Error ? error.message : '页面加载失败')
    })
  }, [isElectronRuntime, normalizedUrl])

  const activeUrl = currentUrl || normalizedUrl || ''

  const quickTargets = useMemo(
    () => [
      ...sessionHosts.slice(0, 3).map((host) => ({
        label: host.alias,
        url: `http://${host.hostname}`
      })),
      { label: 'localhost:8080', url: 'http://localhost:8080' }
    ],
    [sessionHosts]
  )

  const commitUrl = (raw: string) => {
    const normalized = normalizeBrowserUrl(raw)
    if (!normalized) {
      setLoadError('请输入有效的网址，例如 http://127.0.0.1:8080')
      return
    }
    setLoadError(null)
    setAddressInput(normalized)
    setCurrentUrl(normalized)
    onNavigateRef.current(normalized, formatBrowserTabTitle(normalized))

    if (isElectronRuntime) {
      const webview = webviewRef.current
      if (webview && currentUrlRef.current !== normalized) {
        currentUrlRef.current = normalized
        void webview.loadURL(normalized).catch((error) => {
          setLoadError(error instanceof Error ? error.message : '页面加载失败')
        })
      }
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    commitUrl(addressInput)
  }

  const handleBack = () => {
    const webview = webviewRef.current
    if (!webview) return
    try {
      if (webview.canGoBack()) webview.goBack()
    } catch {
      // Ignore navigation history errors while the guest is attaching.
    }
  }

  const handleForward = () => {
    const webview = webviewRef.current
    if (!webview) return
    try {
      if (webview.canGoForward()) webview.goForward()
    } catch {
      // Ignore navigation history errors while the guest is attaching.
    }
  }

  const handleReload = () => {
    if (isElectronRuntime) {
      const webview = webviewRef.current
      if (webview) {
        webview.reload()
        return
      }
    }
    if (activeUrl) setReloadNonce((value) => value + 1)
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)]">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-panel)] bg-[var(--bg-subtle)]/60 px-2">
        <button
          type="button"
          onClick={handleBack}
          disabled={!isElectronRuntime || !canGoBack}
          aria-label="后退"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={!isElectronRuntime || !canGoForward}
          aria-label="前进"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronRightIcon size={13} />
        </button>
        <button
          type="button"
          onClick={handleReload}
          disabled={!activeUrl}
          aria-label="刷新"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <RefreshIcon size={12} className={isLoading ? 'animate-spin' : undefined} />
        </button>

        <form onSubmit={handleSubmit} className="min-w-0 flex-1">
          <label htmlFor={`browser-url-${tabId}`} className="sr-only">
            网址
          </label>
          <input
            id={`browser-url-${tabId}`}
            type="text"
            value={addressInput}
            onChange={(event) => setAddressInput(event.target.value)}
            placeholder="输入网址，如 http://127.0.0.1:8080"
            className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
          />
        </form>

        {activeUrl && activeUrl !== 'about:blank' && (
          <a
            href={activeUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="外部打开"
            title="外部打开"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <ExternalLinkIcon size={12} />
          </a>
        )}
      </div>

      {loadError && (
        <div className="flex shrink-0 items-start gap-2 border-b border-[var(--border-hairline)] bg-[var(--status-err-bg)] px-3 py-2 text-[12px] text-[var(--status-err-ink)]">
          <span className="min-w-0 flex-1 break-words">{loadError}</span>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            aria-label="关闭错误提示"
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-black/10"
          >
            <CloseIcon size={8} />
          </button>
        </div>
      )}

      {!hasUrl ? (
        <div className="flex flex-1 flex-col items-center justify-center px-5 pb-12 text-center">
          <GlobeIcon size={24} className="text-[var(--ink-secondary)]" />
          <p className="mt-2.5 text-[13.5px] text-[var(--ink-secondary)]">
            输入地址验证部署服务
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {quickTargets.map((item) => (
              <button
                key={item.url}
                type="button"
                onClick={() => commitUrl(item.url)}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : isElectronRuntime ? (
        <div className="min-h-0 flex-1 bg-white">
          <div ref={containerRef} className="h-full w-full" />
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 bg-white">
          <iframe
            key={`${activeUrl}-${reloadNonce}`}
            src={activeUrl}
            title={formatBrowserTabTitle(activeUrl)}
            sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
            className="h-full w-full border-0 bg-white"
          />
        </div>
      )}
    </div>
  )
}
