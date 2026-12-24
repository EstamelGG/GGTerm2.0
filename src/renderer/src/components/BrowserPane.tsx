import { getLanguage, translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { FolderOpen, History, KeyRound, ShieldAlert, Star } from 'lucide-react'
import { errorMessage } from '@shared/error-message'
import { formatByteSize } from '@shared/local-file-format'
import type {
  BrowserCredential,
  BrowserCredentialDeleteResult,
  BrowserCredentialMutationResult,
  BrowserDownloadEntry,
  SaveBrowserCredentialInput
} from '@shared/ipc'
import {
  resolveBrowserShortcut,
  type BrowserShortcutAction
} from '@shared/browser-shortcuts'
import {
  buildBrowserCredentialFillScript,
  isBrowserPasswordManagerEnabledForOrigin,
  normalizeBrowserCredentialOrigin,
  type BrowserCredentialFillResult
} from '@shared/browser-credentials'
import {
  BROWSER_AUTOFILL_ANCHOR_CHANNEL,
  BROWSER_LOGIN_CAPTURE_CHANNEL
} from '@shared/browser-channels'
import { getBridge } from '../state/bridge'
import { useDismissable } from '../hooks/useDismissable'
import {
  BROWSER_SESSION_PARTITION,
  formatBrowserTabTitle,
  isCertificateErrorMessage,
  normalizeBrowserUrl
} from '@shared/browser-url'
import {
  normalizeStoredBrowserUrl,
  type BrowserFavorite,
  type BrowserHistoryEntry
} from '../utils/browser-library'
import { shouldRelinquishBrowserViewFocus } from '../utils/browser-view-focus'
import {
  ActivityRingIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GlobeIcon,
  RefreshIcon
} from './Icons'
import { BrowserCredentialsModal } from './BrowserCredentialsModal'

interface BrowserPaneProps {
  tabId: string
  sessionKey?: string
  url?: string
  isActive?: boolean
  agentControlled?: boolean
  onAgentControlSync?: (locked: boolean) => void
  recentUrls: BrowserHistoryEntry[]
  browserHistory: BrowserHistoryEntry[]
  browserFavorites: BrowserFavorite[]
  browserDownloads: BrowserDownloadEntry[]
  browserPasswordDisabledOrigins?: string[]
  onToggleFavorite: (url: string, title?: string) => void
  onClearHistory: () => void
  onBeforeSideEffect?: () => Promise<unknown> | unknown
  onNavigate: (url: string, title: string) => void
  onFaviconChange?: (faviconUrl?: string) => void
}

interface WebviewElement extends HTMLElement {
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
  loadURL: (url: string) => Promise<void>
  reload: () => void
  reloadIgnoringCache?: () => void
  getURL: () => string
  getWebContentsId: () => number
  canGoBack: () => boolean
  goBack: () => void
  canGoForward: () => boolean
  goForward: () => void
  isLoading: () => boolean
  getZoomFactor?: () => number
  setZoomFactor?: (factor: number) => void
}

interface WebviewEvent extends Event {
  url?: string
  title?: string
  favicons?: string[]
  isMainFrame?: boolean
  errorCode?: number
  errorDescription?: string
  validatedURL?: string
}

interface WebviewIpcEvent extends Event {
  channel: string
  args: unknown[]
}

interface BrowserAutofillAnchorState {
  inputKind: 'username' | 'password'
  rect: { x: number; y: number; width: number; height: number }
  viewport: { width: number; height: number }
}

function isCertificateError(errorCode?: number, errorDescription?: string): boolean {
  if (errorDescription?.toUpperCase().startsWith('ERR_CERT_')) return true
  return typeof errorCode === 'number' && errorCode <= -200 && errorCode >= -217
}

function getUrlOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null
  try {
    return new URL(rawUrl).origin
  } catch {
    return null
  }
}

type BrowserLibraryTab = 'history' | 'favorites' | 'downloads'

function formatVisitTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(getLanguage(), {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

function getDownloadStatus(entry: BrowserDownloadEntry): { label: string; className: string } {
  if (entry.state === 'progressing') {
    const percent =
      entry.totalBytes > 0
        ? Math.min(100, Math.round((entry.receivedBytes / entry.totalBytes) * 100))
        : null
    return {
      label: percent !== null ? translate("下载中 {0}%", { 0: percent }) : translate("下载中 {0}", { 0: formatByteSize(entry.receivedBytes) }),
      className: 'text-[var(--accent-link)]'
    }
  }
  if (entry.state === 'completed') {
    return { label: translate("已完成"), className: 'text-[var(--ink-secondary)]' }
  }
  if (entry.state === 'interrupted') {
    return { label: translate("已中断"), className: 'text-[var(--status-err-ink)]' }
  }
  return { label: translate("已取消"), className: 'text-[var(--ink-secondary)]' }
}

export function BrowserPane({
  tabId,
  sessionKey,
  url,
  isActive = true,
  agentControlled = false,
  onAgentControlSync,
  recentUrls,
  browserHistory,
  browserFavorites,
  browserDownloads,
  browserPasswordDisabledOrigins = [],
  onToggleFavorite,
  onClearHistory,
  onBeforeSideEffect,
  onNavigate,
  onFaviconChange
}: BrowserPaneProps) {
  const { language } = useI18n()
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
  const [certificateError, setCertificateError] = useState<{
    url: string
    errorCode?: number
    errorDescription?: string
  } | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [agentControl, setAgentControl] = useState<{ label?: string } | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [libraryTab, setLibraryTab] = useState<BrowserLibraryTab>('history')
  const [confirmClearHistory, setConfirmClearHistory] = useState(false)
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null)
  const [credentialDialogOpen, setCredentialDialogOpen] = useState(false)
  const [credentials, setCredentials] = useState<BrowserCredential[]>([])
  const [credentialsLoading, setCredentialsLoading] = useState(false)
  const [credentialsError, setCredentialsError] = useState<string | null>(null)
  const [credentialMutationBusy, setCredentialMutationBusy] = useState(false)
  const [loginCapture, setLoginCapture] = useState<{
    origin: string
    username: string
    password: string
  } | null>(null)
  const [autofillAnchor, setAutofillAnchor] =
    useState<BrowserAutofillAnchorState | null>(null)
  const [credentialNotice, setCredentialNotice] = useState<{
    tone: 'ok' | 'error'
    message: string
  } | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const paneRootRef = useRef<HTMLDivElement>(null)
  const addressInputRef = useRef<HTMLInputElement>(null)
  const lockOverlayRef = useRef<HTMLDivElement>(null)
  const webviewRef = useRef<WebviewElement | null>(null)
  const libraryButtonRef = useRef<HTMLButtonElement>(null)
  const libraryPanelRef = useRef<HTMLDivElement>(null)
  const credentialRequestSeqRef = useRef(0)
  const credentialDialogOpenRef = useRef(false)
  const credentialsRef = useRef<BrowserCredential[]>([])
  const suppressAutofillUntilRef = useRef(0)
  const activeOriginRef = useRef<string | null>(null)
  const browserPasswordDisabledOriginsRef = useRef<string[]>(browserPasswordDisabledOrigins)
  const credentialNoticeTimerRef = useRef<number | null>(null)
  const desiredUrlRef = useRef(normalizedUrl ?? '')
  const currentUrlRef = useRef(normalizedUrl ?? '')
  const onNavigateRef = useRef(onNavigate)
  const onFaviconChangeRef = useRef(onFaviconChange)
  const onBeforeSideEffectRef = useRef(onBeforeSideEffect)
  const onAgentControlSyncRef = useRef(onAgentControlSync)
  const registeredRef = useRef(false)
  const isActiveRef = useRef(isActive)
  const agentLockedRef = useRef(agentControlled)
  const sessionKeyRef = useRef(sessionKey)
  const shortcutActionRef = useRef<(action: BrowserShortcutAction) => void>(() => {})
  desiredUrlRef.current = normalizedUrl ?? ''
  browserPasswordDisabledOriginsRef.current = browserPasswordDisabledOrigins
  onNavigateRef.current = onNavigate
  onFaviconChangeRef.current = onFaviconChange
  onBeforeSideEffectRef.current = onBeforeSideEffect
  onAgentControlSyncRef.current = onAgentControlSync
  isActiveRef.current = isActive
  sessionKeyRef.current = sessionKey
  credentialDialogOpenRef.current = credentialDialogOpen
  credentialsRef.current = credentials
  const agentLocked = agentControlled || agentControl !== null
  agentLockedRef.current = agentLocked

  const clearFaviconIfOriginChanged = useCallback((nextUrl?: string) => {
    const previousUrl = currentUrlRef.current
    if (
      previousUrl &&
      nextUrl &&
      previousUrl !== nextUrl &&
      getUrlOrigin(previousUrl) !== getUrlOrigin(nextUrl)
    ) {
      onFaviconChangeRef.current?.(undefined)
    }
  }, [])

  const triggerSideEffect = () => {
    if (!isActiveRef.current) return
    void Promise.resolve(onBeforeSideEffectRef.current?.()).catch(() => {})
  }

  const showCredentialNotice = useCallback(
    (message: string, tone: 'ok' | 'error' = 'ok') => {
      setCredentialNotice({ tone, message })
      if (credentialNoticeTimerRef.current !== null) {
        window.clearTimeout(credentialNoticeTimerRef.current)
      }
      credentialNoticeTimerRef.current = window.setTimeout(() => {
        credentialNoticeTimerRef.current = null
        setCredentialNotice(null)
      }, 2600)
    },
    []
  )

  useEffect(() => {
    return () => {
      if (credentialNoticeTimerRef.current !== null) {
        window.clearTimeout(credentialNoticeTimerRef.current)
      }
    }
  }, [])

  const closeLibrary = useCallback(() => {
    setLibraryOpen(false)
    setConfirmClearHistory(false)
    setLibraryNotice(null)
  }, [])

  useDismissable({
    open: libraryOpen,
    onDismiss: closeLibrary,
    ignoreRefs: [libraryButtonRef, libraryPanelRef]
  })

  useEffect(() => {
    if (!isActive && libraryOpen) closeLibrary()
  }, [closeLibrary, isActive, libraryOpen])

  useEffect(() => {
    if (isActive) return
    setCredentialDialogOpen(false)
    setLoginCapture(null)
    setAutofillAnchor(null)
  }, [isActive])

  useEffect(() => {
    if (!agentLocked) return
    setCredentialDialogOpen(false)
    setLoginCapture(null)
    setAutofillAnchor(null)
  }, [agentLocked])

  useEffect(() => {
    return bridge.onBrowserAgentControl((event) => {
      if (event.tabId !== tabId) return
      setAgentControl(event.locked ? { ...(event.label ? { label: event.label } : {}) } : null)
    })
  }, [bridge, tabId])

  useEffect(() => {
    if (!isElectronRuntime || !registeredRef.current || !sessionKey) return
    let webContentsId: number
    try {
      webContentsId = webviewRef.current?.getWebContentsId() ?? 0
    } catch {
      return
    }
    if (!Number.isFinite(webContentsId) || webContentsId <= 0) return
    void bridge.registerBrowserView({
      tabId,
      webContentsId,
      sessionKey
    })
  }, [bridge, isElectronRuntime, sessionKey, tabId])

  useEffect(() => {
    const syncWebviewInert = () => {
      const webview = webviewRef.current
      if (!webview) return
      const shouldBlockFocus =
        credentialDialogOpen || shouldRelinquishBrowserViewFocus(isActive, agentLocked)
      webview.inert = shouldBlockFocus
      if (shouldBlockFocus) {
        try {
          webview.blur()
        } catch {
          // Ignore focus errors while the guest is attaching or detaching.
        }
      }
    }
    syncWebviewInert()
  }, [agentLocked, credentialDialogOpen, isActive])

  useEffect(() => {
    if (!isElectronRuntime || !isActive || !registeredRef.current) return
    bridge.activateBrowserView(tabId)
  }, [bridge, isActive, isElectronRuntime, tabId])

  useEffect(() => {
    setCertificateError(null)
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
    let navigationSeen = false
    const initialUrl = normalizeBrowserUrl(desiredUrlRef.current) ?? desiredUrlRef.current
    if (!initialUrl) return

    const shouldRelinquishFocus = () =>
      credentialDialogOpenRef.current ||
      shouldRelinquishBrowserViewFocus(isActiveRef.current, agentLockedRef.current)
    const blurIfNeeded = () => {
      const relinquish = shouldRelinquishFocus()
      webview.inert = relinquish
      if (!relinquish) return
      try {
        webview.blur()
      } catch {
        // Ignore focus cleanup while the guest is attaching or unmounting.
      }
    }

    currentUrlRef.current = initialUrl
    const webview = document.createElement('webview') as unknown as WebviewElement
    webview.className = 'h-full w-full border-0 bg-white'
    webview.tabIndex = -1
    webview.inert = shouldRelinquishFocus()
    webview.setAttribute('partition', BROWSER_SESSION_PARTITION)
    webview.setAttribute(
      'webpreferences',
      'contextIsolation=yes,nodeIntegration=no,plugins=yes,backgroundThrottling=no'
    )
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
        .registerBrowserView({
          tabId,
          webContentsId,
          ...(sessionKeyRef.current ? { sessionKey: sessionKeyRef.current } : {})
        })
        .then((result) => {
          registering = false
          if (disposed) return
          if (result.ok) {
            registered = true
            registeredRef.current = true
            stopRegisterPoll()
            if (result.agentControl?.locked) {
              setAgentControl({
                ...(result.agentControl.label ? { label: result.agentControl.label } : {})
              })
              onAgentControlSyncRef.current?.(true)
            } else {
              setAgentControl(null)
              onAgentControlSyncRef.current?.(false)
            }
            if (isActiveRef.current) {
              bridge.activateBrowserView(tabId)
            }
          } else {
            setLoadError(result.error ?? translate("内嵌浏览器视图注册失败"))
          }
        })
        .catch((error) => {
          registering = false
          if (!disposed) {
            setLoadError(error instanceof Error ? error.message : translate("内嵌浏览器视图注册失败"))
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
      clearFaviconIfOriginChanged(resolved)
      currentUrlRef.current = resolved
      setCurrentUrl(resolved)
      setAddressInput(resolved)
      setAutofillAnchor(null)
      syncHistoryState()
      if (resolved !== 'about:blank') {
        onNavigateRef.current(resolved, formatBrowserTabTitle(resolved))
      }
    }

    const handleNavigate = (event: Event) => {
      setLoadError(null)
      const nextUrl = (event as WebviewEvent).url
      const shouldTrigger =
        navigationSeen &&
        Boolean(nextUrl) &&
        nextUrl !== currentUrlRef.current &&
        nextUrl !== 'about:blank'
      navigationSeen = true
      updateFromNavigation(nextUrl)
      if (shouldTrigger) triggerSideEffect()
    }

    const handleNavigateInPage = (event: Event) => {
      const detail = event as WebviewEvent
      if (detail.isMainFrame === false) return
      const shouldTrigger =
        navigationSeen &&
        Boolean(detail.url) &&
        detail.url !== currentUrlRef.current
      updateFromNavigation(detail.url)
      if (shouldTrigger) triggerSideEffect()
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

    const handleFaviconUpdated = (event: Event) => {
      if (disposed) return
      const favicons = (event as WebviewEvent).favicons
      const favicon = Array.isArray(favicons)
        ? favicons.find((value): value is string => typeof value === 'string' && value.trim().length > 0)
        : undefined
      onFaviconChangeRef.current?.(favicon)
    }

    const handleStartLoading = () => {
      if (disposed) return
      tryRegisterView()
      setIsLoading(true)
      setLoadError(null)
      setAutofillAnchor(null)
    }

    const handleStopLoading = () => {
      if (disposed) return
      blurIfNeeded()
      setIsLoading(false)
      syncHistoryState()
    }

    const handleFailLoad = (event: Event) => {
      const detail = event as WebviewEvent
      if (detail.isMainFrame === false || detail.errorCode === -3) return
      setIsLoading(false)
      if (isCertificateError(detail.errorCode, detail.errorDescription)) {
        setCertificateError({
          url: detail.validatedURL || detail.url || currentUrlRef.current,
          ...(typeof detail.errorCode === 'number' ? { errorCode: detail.errorCode } : {}),
          ...(detail.errorDescription ? { errorDescription: detail.errorDescription } : {})
        })
        setLoadError(null)
        return
      }
      setCertificateError(null)
      setLoadError(
        detail.errorDescription
          ? translate("页面加载失败：{0}", { 0: detail.errorDescription })
          : translate("页面加载失败（错误 {0}）", { 0: detail.errorCode ?? translate("未知") })
      )
    }

    const handleFocus = (event: Event) => {
      const previousTarget = (event as FocusEvent).relatedTarget
      blurIfNeeded()
      if (
        shouldRelinquishFocus() &&
        previousTarget instanceof HTMLElement &&
        previousTarget !== (webview as unknown as HTMLElement) &&
        document.contains(previousTarget) &&
        document.hasFocus()
      ) {
        previousTarget.focus({ preventScroll: true })
      }
    }

    const handleIpcMessage = (event: Event) => {
      if (disposed) return
      const detail = event as WebviewIpcEvent
      const payload = detail.args[0]
      if (detail.channel === BROWSER_AUTOFILL_ANCHOR_CHANNEL) {
        if (!payload || typeof payload !== 'object') return
        const record = payload as Record<string, unknown>
        if (record.visible !== true) {
          setAutofillAnchor(null)
          return
        }
        if (
          agentLockedRef.current ||
          performance.now() < suppressAutofillUntilRef.current
        ) {
          setAutofillAnchor(null)
          return
        }
        const currentOrigin = getUrlOrigin(currentUrlRef.current)
        if (!currentOrigin) {
          setAutofillAnchor(null)
          return
        }
        if (
          !isBrowserPasswordManagerEnabledForOrigin(
            currentOrigin,
            browserPasswordDisabledOriginsRef.current
          )
        ) {
          setAutofillAnchor(null)
          return
        }
        const rect = record.rect
        const viewport = record.viewport
        if (
          !rect ||
          typeof rect !== 'object' ||
          !viewport ||
          typeof viewport !== 'object'
        ) {
          return
        }
        const rectRecord = rect as Record<string, unknown>
        const viewportRecord = viewport as Record<string, unknown>
        const values = [
          rectRecord.x,
          rectRecord.y,
          rectRecord.width,
          rectRecord.height,
          viewportRecord.width,
          viewportRecord.height
        ]
        if (
          values.some((value) => typeof value !== 'number' || !Number.isFinite(value)) ||
          Number(rectRecord.width) <= 0 ||
          Number(rectRecord.height) <= 0 ||
          Number(viewportRecord.width) <= 0 ||
          Number(viewportRecord.height) <= 0
        ) {
          setAutofillAnchor(null)
          return
        }
        setAutofillAnchor({
          inputKind: record.inputKind === 'password' ? 'password' : 'username',
          rect: {
            x: Number(rectRecord.x),
            y: Number(rectRecord.y),
            width: Number(rectRecord.width),
            height: Number(rectRecord.height)
          },
          viewport: {
            width: Number(viewportRecord.width),
            height: Number(viewportRecord.height)
          }
        })
        return
      }
      if (detail.channel !== BROWSER_LOGIN_CAPTURE_CHANNEL) return
      if (!payload || typeof payload !== 'object') return
      const record = payload as Record<string, unknown>
      if (
        typeof record.origin !== 'string' ||
        typeof record.username !== 'string' ||
        typeof record.password !== 'string'
      ) {
        return
      }
      const currentOrigin = getUrlOrigin(currentUrlRef.current)
      if (!currentOrigin || record.origin !== currentOrigin) return
      if (
        !isBrowserPasswordManagerEnabledForOrigin(
          currentOrigin,
          browserPasswordDisabledOriginsRef.current
        )
      ) {
        return
      }
      if (agentLockedRef.current) return
      const username = record.username.trim()
      if (!username || record.password.length === 0) return
      const existing = credentialsRef.current.find(
        (credential) =>
          credential.origin === currentOrigin && credential.username === username
      )
      if (existing?.password === record.password) return
      setLoginCapture({
        origin: currentOrigin,
        username,
        password: record.password
      })
      setAutofillAnchor(null)
      setCredentialDialogOpen(false)
      setLibraryOpen(false)
    }

    const handleDomReady = () => {
      if (disposed) return
      blurIfNeeded()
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
            const msg = errorMessage(error)
            if (!/ERR_ABORTED|-3/.test(msg) && !isCertificateErrorMessage(msg)) {
              setLoadError(msg || translate("页面加载失败"))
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
    webview.addEventListener('page-favicon-updated', handleFaviconUpdated)
    webview.addEventListener('did-fail-load', handleFailLoad)
    webview.addEventListener('focus', handleFocus)
    webview.addEventListener('ipc-message', handleIpcMessage)

    container.replaceChildren(webview)
    webviewRef.current = webview
    blurIfNeeded()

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
      webview.removeEventListener('page-favicon-updated', handleFaviconUpdated)
      webview.removeEventListener('did-fail-load', handleFailLoad)
      webview.removeEventListener('focus', handleFocus)
      webview.removeEventListener('ipc-message', handleIpcMessage)
      if (registered || webviewRef.current === webview) {
        registeredRef.current = false
        bridge.unregisterBrowserView(tabId)
      }
      webview.remove()
      if (webviewRef.current === webview) {
        webviewRef.current = null
      }
    }
  }, [bridge, clearFaviconIfOriginChanged, hasUrl, isElectronRuntime, tabId])

  useEffect(() => {
    if (!isElectronRuntime || !normalizedUrl) return
    const webview = webviewRef.current
    if (!webview) return
    if (normalizedUrl === currentUrlRef.current) return
    clearFaviconIfOriginChanged(normalizedUrl)
    currentUrlRef.current = normalizedUrl
    setLoadError(null)
    void webview.loadURL(normalizedUrl).catch((error) => {
      const message = error instanceof Error ? error.message : translate("页面加载失败")
      if (!isCertificateErrorMessage(message)) {
        setLoadError(message)
      }
    })
  }, [clearFaviconIfOriginChanged, isElectronRuntime, normalizedUrl])

  const activeUrl = currentUrl || normalizedUrl || ''
  const activeOrigin = useMemo(
    () => normalizeBrowserCredentialOrigin(activeUrl),
    [activeUrl]
  )
  activeOriginRef.current = activeOrigin
  const passwordManagerEnabled = activeOrigin
    ? isBrowserPasswordManagerEnabledForOrigin(
        activeOrigin,
        browserPasswordDisabledOrigins
      )
    : false

  const refreshCredentials = useCallback(
    async (originOverride?: string | null) => {
      const origin =
        originOverride === undefined ? activeOriginRef.current : originOverride
      const requestSeq = ++credentialRequestSeqRef.current
      if (!origin || !isElectronRuntime) {
        setCredentials([])
        setCredentialsLoading(false)
        setCredentialsError(null)
        return
      }
      setCredentialsLoading(true)
      setCredentialsError(null)
      try {
        const list = await bridge.listBrowserCredentials(origin)
        if (requestSeq !== credentialRequestSeqRef.current) return
        setCredentials(list)
      } catch (error) {
        if (requestSeq !== credentialRequestSeqRef.current) return
        setCredentialsError(error instanceof Error ? error.message : translate("读取网站账号失败"))
      } finally {
        if (requestSeq === credentialRequestSeqRef.current) {
          setCredentialsLoading(false)
        }
      }
    },
    [bridge, isElectronRuntime]
  )

  useEffect(() => {
    credentialRequestSeqRef.current += 1
    setCredentials([])
    setCredentialsError(null)
    setLoginCapture(null)
    setCredentialDialogOpen(false)
    setAutofillAnchor(null)
    if (!activeOrigin || !isElectronRuntime) {
      setCredentialsLoading(false)
      return
    }
    void refreshCredentials(activeOrigin)
  }, [activeOrigin, isElectronRuntime, refreshCredentials])

  useEffect(() => {
    if (passwordManagerEnabled) return
    setCredentialDialogOpen(false)
    setLoginCapture(null)
    setAutofillAnchor(null)
  }, [passwordManagerEnabled])

  const activeOriginCredentials = useMemo(
    () =>
      activeOrigin && passwordManagerEnabled
        ? credentials.filter((credential) => credential.origin === activeOrigin)
        : [],
    [activeOrigin, credentials, passwordManagerEnabled]
  )

  const handleToggleCredentials = () => {
    if (agentLocked || !isElectronRuntime || !activeOrigin || !passwordManagerEnabled) return
    if (credentialDialogOpen) {
      setCredentialDialogOpen(false)
      return
    }
    closeLibrary()
    setLoginCapture(null)
    setCredentialNotice(null)
    setAutofillAnchor(null)
    setCredentialDialogOpen(true)
    void refreshCredentials(activeOrigin)
  }

  const handleSaveCredential = useCallback(
    async (input: SaveBrowserCredentialInput): Promise<BrowserCredentialMutationResult> => {
      const origin = activeOriginRef.current
      if (!origin) return { ok: false, error: translate("当前页面不是可保存账号的网站") }
      if (
        !isBrowserPasswordManagerEnabledForOrigin(
          origin,
          browserPasswordDisabledOriginsRef.current
        )
      ) {
        return { ok: false, error: translate("此网站已停用密码管理器") }
      }
      const result = await bridge.saveBrowserCredential({ ...input, origin })
      if (result.ok) await refreshCredentials(origin)
      return result
    },
    [bridge, refreshCredentials]
  )

  const handleDeleteCredential = useCallback(
    async (id: string): Promise<BrowserCredentialDeleteResult> => {
      const result = await bridge.deleteBrowserCredential(id)
      if (result.ok) await refreshCredentials(activeOriginRef.current)
      return result
    },
    [bridge, refreshCredentials]
  )

  const handleFillCredential = useCallback(
    async (credential: BrowserCredential): Promise<{ ok: boolean; error?: string }> => {
      if (agentLockedRef.current) {
        return { ok: false, error: translate("Agent 正在操作网页，暂时无法填充账号") }
      }
      if (!isElectronRuntime) {
        return { ok: false, error: translate("浏览器预览模式不支持填充网站账号") }
      }
      if (
        !isBrowserPasswordManagerEnabledForOrigin(
          credential.origin,
          browserPasswordDisabledOriginsRef.current
        )
      ) {
        return { ok: false, error: translate("此网站已停用密码管理器") }
      }
      const webview = webviewRef.current
      if (!webview) return { ok: false, error: translate("网页视图尚未就绪") }
      suppressAutofillUntilRef.current = performance.now() + 900
      setAutofillAnchor(null)
      try {
        const raw = await webview.executeJavaScript(
          buildBrowserCredentialFillScript(credential.username, credential.password),
          true
        )
        const result =
          raw && typeof raw === 'object'
            ? (raw as BrowserCredentialFillResult)
            : null
        if (!result?.ok) {
          return {
            ok: false,
            error:
              result?.reason === 'password-input-not-found'
                ? translate("当前页面未找到可见的密码输入框")
                : translate("无法填充账号，请刷新页面后重试")
          }
        }
        setCredentialDialogOpen(false)
        showCredentialNotice(
          result.filledUsername
            ? translate("已填充账号 {0}", { 0: credential.username })
            : translate("已填充密码（未找到账号输入框）")
        )
        return { ok: true }
      } catch {
        return { ok: false, error: translate("无法填充账号，请确认页面已加载完成") }
      }
    },
    [isElectronRuntime, showCredentialNotice]
  )

  const handleSaveCapturedLogin = async () => {
    const capture = loginCapture
    if (
      !capture ||
      credentialMutationBusy ||
      !isBrowserPasswordManagerEnabledForOrigin(
        capture.origin,
        browserPasswordDisabledOriginsRef.current
      )
    ) {
      return
    }
    setCredentialMutationBusy(true)
    try {
      const result = await bridge.saveBrowserCredential(capture)
      if (!result.ok) {
        showCredentialNotice(result.error ?? translate("保存账号失败"), 'error')
        return
      }
      setLoginCapture(null)
      await refreshCredentials(capture.origin)
      showCredentialNotice(result.updated ? translate("已更新网站账号") : translate("已保存网站账号"))
    } catch (error) {
      showCredentialNotice(
        error instanceof Error ? error.message : translate("保存账号失败"),
        'error'
      )
    } finally {
      setCredentialMutationBusy(false)
    }
  }

  const favoriteUrlSet = useMemo(
    () => new Set(browserFavorites.map((favorite) => favorite.url)),
    [browserFavorites]
  )
  const normalizedActivePageUrl = useMemo(
    () => (activeUrl ? normalizeStoredBrowserUrl(activeUrl) : null),
    [activeUrl]
  )
  const isCurrentFavorite = Boolean(
    normalizedActivePageUrl && favoriteUrlSet.has(normalizedActivePageUrl)
  )
  const currentPageTitle = useMemo(() => {
    if (!normalizedActivePageUrl) return ''
    return (
      browserHistory.find((entry) => entry.url === normalizedActivePageUrl)?.title ??
      formatBrowserTabTitle(normalizedActivePageUrl)
    )
  }, [browserHistory, normalizedActivePageUrl, language])

  const handleToggleFavorite = () => {
    if (agentLocked || !normalizedActivePageUrl) return
    onToggleFavorite(normalizedActivePageUrl, currentPageTitle)
  }

  const handleToggleLibrary = () => {
    if (libraryOpen) {
      closeLibrary()
      return
    }
    setCredentialDialogOpen(false)
    setLoginCapture(null)
    setAutofillAnchor(null)
    setLibraryTab('history')
    setConfirmClearHistory(false)
    setLibraryNotice(null)
    setLibraryOpen(true)
  }

  const switchLibraryTab = (tab: BrowserLibraryTab) => {
    setLibraryTab(tab)
    setConfirmClearHistory(false)
    setLibraryNotice(null)
  }

  const commitUrl = (raw: string) => {
    if (agentLocked) return
    const normalized = normalizeBrowserUrl(raw)
    if (!normalized) {
      setLoadError(translate("请输入有效的网址，例如 http://127.0.0.1:8080"))
      return
    }
    setLoadError(null)
    setCertificateError(null)
    setAddressInput(normalized)
    setCurrentUrl(normalized)
    triggerSideEffect()
    clearFaviconIfOriginChanged(normalized)
    onNavigateRef.current(normalized, formatBrowserTabTitle(normalized))

    if (isElectronRuntime) {
      const webview = webviewRef.current
      if (webview && currentUrlRef.current !== normalized) {
        currentUrlRef.current = normalized
        void webview.loadURL(normalized).catch((error) => {
          const message = error instanceof Error ? error.message : translate("页面加载失败")
          if (!isCertificateErrorMessage(message)) {
            setLoadError(message)
          }
        })
      }
    }
  }

  const navigateFromLibrary = (targetUrl: string) => {
    if (agentLocked) return
    closeLibrary()
    commitUrl(targetUrl)
  }

  const handleOpenDownload = async (entry: BrowserDownloadEntry) => {
    if (!entry.path) return
    try {
      const result = await bridge.openLocalPathExternal(entry.path)
      if (!result.ok) setLibraryNotice(result.error ?? translate("无法打开下载文件"))
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : translate("无法打开下载文件"))
    }
  }

  const handleRevealDownload = async (entry: BrowserDownloadEntry) => {
    if (!entry.path) return
    try {
      const result = await bridge.revealLocalPath(entry.path)
      if (!result.ok) setLibraryNotice(result.error ?? translate("无法定位下载文件"))
    } catch (error) {
      setLibraryNotice(error instanceof Error ? error.message : translate("无法定位下载文件"))
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (agentLocked) return
    commitUrl(addressInput)
  }

  const handleBack = () => {
    if (agentLocked) return
    triggerSideEffect()
    const webview = webviewRef.current
    if (!webview) return
    try {
      if (webview.canGoBack()) webview.goBack()
    } catch {
      // Ignore navigation history errors while the guest is attaching.
    }
  }

  const handleForward = () => {
    if (agentLocked) return
    triggerSideEffect()
    const webview = webviewRef.current
    if (!webview) return
    try {
      if (webview.canGoForward()) webview.goForward()
    } catch {
      // Ignore navigation history errors while the guest is attaching.
    }
  }

  const handleReload = () => {
    if (agentLocked) return
    triggerSideEffect()
    if (isElectronRuntime) {
      const webview = webviewRef.current
      if (webview) {
        webview.reload()
        return
      }
    }
    if (activeUrl) setReloadNonce((value) => value + 1)
  }

  const handleHardReload = () => {
    if (agentLocked) return
    triggerSideEffect()
    if (isElectronRuntime) {
      const webview = webviewRef.current
      if (webview) {
        if (webview.reloadIgnoringCache) webview.reloadIgnoringCache()
        else webview.reload()
        return
      }
    }
    if (activeUrl) setReloadNonce((value) => value + 1)
  }

  const adjustZoom = (action: 'zoom-in' | 'zoom-out' | 'zoom-reset') => {
    if (agentLocked || !isElectronRuntime) return
    const webview = webviewRef.current
    if (!webview?.setZoomFactor) return
    let current = 1
    try {
      current = webview.getZoomFactor?.() ?? 1
    } catch {
      current = 1
    }
    const next =
      action === 'zoom-reset'
        ? 1
        : Math.max(
            0.5,
            Math.min(3, Math.round((current + (action === 'zoom-in' ? 0.1 : -0.1)) * 100) / 100)
          )
    try {
      webview.setZoomFactor(next)
    } catch {
      // Ignore zoom errors while the guest is detaching.
    }
  }

  const handleBrowserShortcut = (action: BrowserShortcutAction) => {
    if (agentLocked) return
    switch (action) {
      case 'focus-address':
        addressInputRef.current?.focus()
        addressInputRef.current?.select()
        break
      case 'reload':
        handleReload()
        break
      case 'hard-reload':
        handleHardReload()
        break
      case 'back':
        handleBack()
        break
      case 'forward':
        handleForward()
        break
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        adjustZoom(action)
        break
    }
  }
  shortcutActionRef.current = handleBrowserShortcut

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    const action = resolveBrowserShortcut(
      {
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey
      },
      bridge.getPlatform()
    )
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    handleBrowserShortcut(action)
  }

  useEffect(() => {
    return bridge.onBrowserShortcut((event) => {
      let ownWebContentsId = 0
      try {
        ownWebContentsId = webviewRef.current?.getWebContentsId() ?? 0
      } catch {
        ownWebContentsId = 0
      }
      if (!ownWebContentsId || event.webContentsId !== ownWebContentsId) return
      shortcutActionRef.current(event.action)
    })
  }, [bridge])

  const handleContinueUnsafeCertificate = async () => {
    if (agentLocked || !certificateError) return
    const targetUrl = certificateError.url
    try {
      const allowed = await bridge.allowBrowserCertificate(tabId, targetUrl)
      if (!allowed) {
        setLoadError(translate("无法放行该证书，请重试或检查网页标签状态"))
        return
      }
      setCertificateError(null)
      setLoadError(null)
      const webview = webviewRef.current
      if (!webview) return
      currentUrlRef.current = targetUrl
      await webview.loadURL(targetUrl)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : translate("继续访问失败"))
    }
  }

  const handleDismissCertificateError = () => {
    if (agentLocked) return
    setCertificateError(null)
    const webview = webviewRef.current
    if (!webview) return
    try {
      if (webview.canGoBack()) webview.goBack()
    } catch {
      // Ignore history errors after a failed certificate navigation.
    }
  }

  const handleInterruptAgentControl = async () => {
    setAgentControl(null)
    onAgentControlSyncRef.current?.(false)
    try {
      await bridge.releaseBrowserAgentControl(tabId)
    } catch {
      // The main process may already have released the control lock.
    }
  }

  const loginCaptureIsUpdate = Boolean(
    loginCapture &&
      activeOriginCredentials.some(
        (credential) => credential.username === loginCapture.username
      )
  )
  const autofillPlacement =
    autofillAnchor &&
    !agentLocked &&
    passwordManagerEnabled &&
    !credentialDialogOpen &&
    !libraryOpen &&
    isElectronRuntime &&
    activeOriginCredentials.length > 0
      ? (() => {
          const container = containerRef.current
          const paneRoot = paneRootRef.current
          if (!container || !paneRoot) return null
          const containerRect = container.getBoundingClientRect()
          const paneRect = paneRoot.getBoundingClientRect()
          const containerWidth = containerRect.width
          const containerHeight = containerRect.height
          const offsetX = containerRect.left - paneRect.left
          const offsetY = containerRect.top - paneRect.top
          const { rect, viewport } = autofillAnchor
          if (
            containerWidth <= 0 ||
            containerHeight <= 0 ||
            viewport.width <= 0 ||
            viewport.height <= 0
          ) {
            return null
          }
          const scaleX = containerWidth / viewport.width
          const scaleY = containerHeight / viewport.height
          const width = Math.min(
            Math.max(rect.width * scaleX, 260),
            Math.max(220, containerWidth - 16)
          )
          const left = Math.min(
            Math.max(offsetX + 8, offsetX + rect.x * scaleX),
            offsetX + Math.max(8, containerWidth - width - 8)
          )
          const topEdge = offsetY + rect.y * scaleY
          const bottomEdge = offsetY + (rect.y + rect.height) * scaleY
          const estimatedHeight =
            Math.min(activeOriginCredentials.length, 4) * 48 + 42
          let showAbove = bottomEdge + estimatedHeight + 8 > offsetY + containerHeight
          if (showAbove && topEdge - estimatedHeight - 6 < offsetY + 8) {
            showAbove = false
          }
          return {
            left,
            top: showAbove ? topEdge - 6 : bottomEdge + 6,
            width,
            showAbove
          }
        })()
      : null

  return (
    <div
      ref={paneRootRef}
      className="relative flex h-full flex-col bg-[var(--bg-canvas)]"
      onKeyDown={handleKeyDown}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-panel)] bg-[var(--bg-subtle)] px-2">
        <button
          type="button"
          onClick={handleBack}
          disabled={agentLocked || !isElectronRuntime || !canGoBack}
          aria-label={translate("后退")}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={agentLocked || !isElectronRuntime || !canGoForward}
          aria-label={translate("前进")}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronRightIcon size={13} />
        </button>
        <button
          type="button"
          onClick={handleReload}
          disabled={agentLocked || !activeUrl}
          aria-label={translate("刷新")}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <RefreshIcon size={12} className={isLoading ? 'animate-spin' : undefined} />
        </button>

        <form onSubmit={handleSubmit} className="min-w-0 flex-1">
          <label htmlFor={`browser-url-${tabId}`} className="sr-only">{translate("网址")}</label>
          <input
            ref={addressInputRef}
            id={`browser-url-${tabId}`}
            type="text"
            value={addressInput}
            onChange={(event) => setAddressInput(event.target.value)}
            disabled={agentLocked}
            placeholder={translate("输入网址，如 http://127.0.0.1:8080")}
            className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] disabled:cursor-not-allowed disabled:opacity-60"
          />
        </form>

        {activeUrl && activeUrl !== 'about:blank' && (
          <>
            <button
              type="button"
              onClick={handleToggleFavorite}
              disabled={agentLocked || !normalizedActivePageUrl}
              aria-label={isCurrentFavorite ? translate("取消收藏") : translate("收藏此页面")}
              title={isCurrentFavorite ? translate("取消收藏") : translate("收藏此页面")}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
            >
              <Star
                size={13}
                strokeWidth={1.6}
                className={isCurrentFavorite ? 'fill-current text-[var(--warning)]' : undefined}
              />
            </button>
            <a
              href={activeUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={translate("外部打开")}
              title={translate("外部打开")}
              onClick={(event) => {
                if (agentLocked) event.preventDefault()
              }}
              aria-disabled={agentLocked}
              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] ${
                agentLocked ? 'pointer-events-none opacity-40' : ''
              }`}
            >
              <ExternalLinkIcon size={12} />
            </a>
          </>
        )}
        <button
          type="button"
          onClick={handleToggleCredentials}
          disabled={agentLocked || !isElectronRuntime || !activeOrigin || !passwordManagerEnabled}
          aria-label={translate("网站账号密码")}
          title={
            !isElectronRuntime
              ? translate("桌面端支持保存网站账号")
              : !activeOrigin
                ? translate("打开网站后可保存账号")
                : !passwordManagerEnabled
                  ? translate("此网站已停用密码管理器，可在「设置 → 浏览器 → 密码管理器」中开启")
                : activeOriginCredentials.length > 0
                  ? translate("网站账号（已保存 {0} 个）", { 0: activeOriginCredentials.length })
                  : translate("保存网站账号密码")
          }
          aria-expanded={credentialDialogOpen && passwordManagerEnabled}
          aria-haspopup="dialog"
          className={`relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 ${
            credentialDialogOpen
              ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          <KeyRound size={13} strokeWidth={1.6} />
          {activeOriginCredentials.length > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
            />
          )}
        </button>
        <button
          ref={libraryButtonRef}
          type="button"
          onClick={handleToggleLibrary}
          aria-label={translate("历史、收藏与下载")}
          title={translate("历史、收藏与下载")}
          aria-expanded={libraryOpen}
          aria-haspopup="dialog"
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] ${
            libraryOpen
              ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          <History size={13} strokeWidth={1.6} />
        </button>
      </div>

      {libraryOpen && (
        <>
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 top-9 z-[35]"
            onMouseDown={(event) => {
              event.preventDefault()
              closeLibrary()
            }}
          />
          <div
            ref={libraryPanelRef}
            role="dialog"
            aria-label={translate("浏览器历史、收藏与下载")}
            className="absolute right-2 top-[40px] z-40 flex flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)]"
            style={{
              width: 'min(360px, calc(100% - 16px))',
              maxHeight: 'min(460px, calc(100% - 52px))',
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
              {(
                [
                  ['history', translate("历史"), browserHistory.length],
                  ['favorites', translate("收藏"), browserFavorites.length],
                  ['downloads', translate("下载"), browserDownloads.length]
                ] as const
              ).map(([tab, label, count]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => switchLibraryTab(tab)}
                  className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors ${
                    libraryTab === tab
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span>{label}</span>
                  {count > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums opacity-70">
                      {count}
                    </span>
                  )}
                </button>
              ))}
              <span className="flex-1" />
              {libraryTab === 'history' && browserHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (!confirmClearHistory) {
                      setConfirmClearHistory(true)
                      return
                    }
                    setConfirmClearHistory(false)
                    onClearHistory()
                  }}
                  className={`inline-flex h-6 items-center rounded-md px-1.5 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)] ${
                    confirmClearHistory
                      ? 'text-[var(--status-err-ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {confirmClearHistory ? translate("确认清空") : translate("清空")}
                </button>
              )}
              <button
                type="button"
                onClick={closeLibrary}
                aria-label={translate("关闭")}
                title={translate("关闭")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={9} />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {libraryTab === 'history' &&
                (browserHistory.length === 0 ? (
                  <div className="px-3 py-8 text-center text-[12.5px] text-[var(--ink-secondary)]">{translate("暂无浏览历史")}</div>
                ) : (
                  <div className="space-y-0.5">
                    {browserHistory.map((entry) => {
                      const isFavorite = favoriteUrlSet.has(entry.url)
                      return (
                        <div
                          key={entry.id}
                          className="group flex items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <button
                            type="button"
                            onClick={() => navigateFromLibrary(entry.url)}
                            disabled={agentLocked}
                            title={entry.url}
                            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <GlobeIcon
                              size={12}
                              className="shrink-0 text-[var(--ink-secondary)]"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[12.5px] text-[var(--ink-primary)]">
                                {entry.title}
                              </span>
                              <span className="block truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                                {entry.url}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                              {formatVisitTime(entry.visitedAt)}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleFavorite(entry.url, entry.title)}
                            aria-label={isFavorite ? translate("取消收藏") : translate("收藏")}
                            title={isFavorite ? translate("取消收藏") : translate("收藏")}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          >
                            <Star
                              size={12}
                              strokeWidth={1.6}
                              className={
                                isFavorite ? 'fill-current text-[var(--warning)]' : undefined
                              }
                            />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                ))}

              {libraryTab === 'favorites' &&
                (browserFavorites.length === 0 ? (
                  <div className="px-3 py-8 text-center text-[12.5px] text-[var(--ink-secondary)]">{translate("暂无收藏，点击地址栏右侧星标收藏页面")}</div>
                ) : (
                  <div className="space-y-0.5">
                    {browserFavorites.map((favorite) => (
                      <div
                        key={favorite.id}
                        className="group flex items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <button
                          type="button"
                          onClick={() => navigateFromLibrary(favorite.url)}
                          disabled={agentLocked}
                          title={favorite.url}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <GlobeIcon
                            size={12}
                            className="shrink-0 text-[var(--ink-secondary)]"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] text-[var(--ink-primary)]">
                              {favorite.title}
                            </span>
                            <span className="block truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                              {favorite.url}
                            </span>
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                            {formatVisitTime(favorite.addedAt)}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(favorite.url, favorite.title)}
                          aria-label={translate("取消收藏")}
                          title={translate("取消收藏")}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <Star
                            size={12}
                            strokeWidth={1.6}
                            className="fill-current text-[var(--warning)]"
                          />
                        </button>
                      </div>
                    ))}
                  </div>
                ))}

              {libraryTab === 'downloads' &&
                (browserDownloads.length === 0 ? (
                  <div className="px-3 py-8 text-center text-[12.5px] text-[var(--ink-secondary)]">{translate("暂无下载记录")}</div>
                ) : (
                  <div className="space-y-0.5">
                    {browserDownloads.map((entry) => {
                      const status = getDownloadStatus(entry)
                      const canOpen = Boolean(entry.path) && entry.state !== 'cancelled'
                      return (
                        <div
                          key={entry.id}
                          className="flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <FileTextIcon
                            size={13}
                            className="mt-0.5 shrink-0 text-[var(--ink-secondary)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="truncate text-[12.5px] text-[var(--ink-primary)]"
                              title={entry.path || entry.filename}
                            >
                              {entry.filename}
                            </div>
                            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
                              <span className={`shrink-0 ${status.className}`}>{status.label}</span>
                              {entry.totalBytes > 0 && entry.state !== 'cancelled' && (
                                <span className="shrink-0 font-mono tabular-nums">
                                  {formatByteSize(entry.totalBytes)}
                                </span>
                              )}
                              <span
                                className="min-w-0 truncate font-mono opacity-75"
                                title={entry.url}
                              >
                                {entry.url}
                              </span>
                            </div>
                            {entry.state === 'progressing' && entry.totalBytes > 0 && (
                              <div className="mt-1 h-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round((entry.receivedBytes / entry.totalBytes) * 100)
                                    )}%`
                                  }}
                                />
                              </div>
                            )}
                          </div>
                          {entry.path && (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => void handleOpenDownload(entry)}
                                disabled={!canOpen}
                                aria-label={translate("打开文件")}
                                title={translate("打开文件")}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                              >
                                <ExternalLinkIcon size={11} />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRevealDownload(entry)}
                                aria-label={translate("在文件夹中显示")}
                                title={translate("在文件夹中显示")}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                              >
                                <FolderOpen size={12} strokeWidth={1.6} />
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ))}
            </div>

            {libraryNotice && (
              <div className="shrink-0 border-t border-[var(--border-hairline)] px-3 py-1.5 text-[11.5px] text-[var(--status-err-ink)]">
                {libraryNotice}
              </div>
            )}
          </div>
        </>
      )}

      {credentialNotice && (
        <div
          role="status"
          className={`pointer-events-none absolute bottom-3 right-2 z-[45] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] ${
            credentialNotice.tone === 'error'
              ? 'text-[var(--status-err-ink)]'
              : 'text-[var(--ink-primary)]'
          }`}
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          {credentialNotice.message}
        </div>
      )}

      {autofillPlacement && (
        <div
          role="listbox"
          aria-label={translate("填入已保存的网站账号")}
          className="absolute z-[38] flex flex-col overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)]"
          style={{
            left: autofillPlacement.left,
            top: autofillPlacement.top,
            width: autofillPlacement.width,
            transform: autofillPlacement.showAbove ? 'translateY(-100%)' : undefined,
            boxShadow: 'var(--shadow-popover)'
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="min-h-0 overflow-y-auto p-1" style={{ maxHeight: 192 }}>
            {activeOriginCredentials.map((credential) => (
              <button
                key={credential.id}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setAutofillAnchor(null)
                  void handleFillCredential(credential)
                }}
                className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
                  <KeyRound size={11} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                    {credential.username}
                  </span>
                  <span className="mt-0.5 block font-mono text-[10px] tracking-[0.2em] text-[var(--ink-secondary)]">
                    ••••••••
                  </span>
                </span>
                <span className="shrink-0 text-[11px] font-medium text-[var(--accent-link)]">{translate("填入")}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setAutofillAnchor(null)
              handleToggleCredentials()
            }}
            className="flex shrink-0 items-center gap-2 border-t border-[var(--border-hairline)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <KeyRound size={11} />
            <span className="min-w-0 flex-1 truncate">{translate("管理已保存账号…")}</span>
            <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-70">
              {activeOriginCredentials.length}
            </span>
          </button>
        </div>
      )}

      {loginCapture && !libraryOpen && !credentialDialogOpen && !agentLocked && (
        <div
          role="status"
          className="absolute right-2 top-[40px] z-40 w-[min(330px,calc(100%-16px))] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-[var(--ink-primary)]"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <div className="flex items-start gap-2">
            <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <KeyRound size={13} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-medium">
                {loginCaptureIsUpdate ? translate("更新网站账号密码？") : translate("保存此网站账号？")}
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                {loginCapture.username} · {loginCapture.origin}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLoginCapture(null)}
              aria-label={translate("忽略保存账号")}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <CloseIcon size={9} />
            </button>
          </div>
          <div className="mt-2.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={credentialMutationBusy}
              onClick={() => setLoginCapture(null)}
              className="inline-flex h-7 items-center rounded-md px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >{translate("忽略")}</button>
            <button
              type="button"
              disabled={credentialMutationBusy}
              onClick={() => void handleSaveCapturedLogin()}
              className="inline-flex h-7 items-center rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[11.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
            >
              {credentialMutationBusy
                ? translate("保存中…")
                : loginCaptureIsUpdate
                  ? translate("更新账号")
                  : translate("保存账号")}
            </button>
          </div>
        </div>
      )}

      <BrowserCredentialsModal
        open={credentialDialogOpen && Boolean(activeOrigin) && passwordManagerEnabled}
        origin={activeOrigin ?? ''}
        credentials={activeOriginCredentials}
        loading={credentialsLoading}
        loadError={credentialsError}
        onClose={() => setCredentialDialogOpen(false)}
        onRefresh={() => void refreshCredentials(activeOrigin)}
        onSave={handleSaveCredential}
        onDelete={handleDeleteCredential}
        onFill={handleFillCredential}
      />

      {loadError && (
        <div className="pointer-events-none absolute inset-x-0 top-10 z-30 flex justify-center px-3">
          <div
            role="alert"
            className="pointer-events-auto flex max-w-[min(560px,100%)] items-start gap-2 rounded-xl border border-[var(--status-err-dot)]/35 bg-[var(--status-err-bg)] px-3 py-2 text-[12px] leading-snug text-[var(--status-err-ink)]"
            style={{ boxShadow: 'var(--shadow-popover)' }}
          >
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <button
              type="button"
              onClick={() => setLoadError(null)}
              aria-label={translate("关闭错误提示")}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-hover)]"
            >
              <CloseIcon size={8} />
            </button>
          </div>
        </div>
      )}

      {!hasUrl ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-5">
          <div className="mx-auto w-full max-w-[460px]">
            <div className="flex flex-col items-center pt-2 text-center">
              <GlobeIcon size={24} className="text-[var(--ink-secondary)]" />
              <p className="mt-2.5 text-[13.5px] text-[var(--ink-secondary)]">{translate("输入地址验证部署服务")}</p>
            </div>

            {recentUrls.length > 0 && (
              <section className="mt-6">
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <h3 className="text-[11.5px] font-medium text-[var(--ink-secondary)]">{translate("最近访问")}</h3>
                  <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">{translate("最近 5 个")}</span>
                </div>
                <div className="space-y-0.5">
                  {recentUrls.slice(0, 5).map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => commitUrl(entry.url)}
                      disabled={agentLocked}
                      title={entry.url}
                      className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <GlobeIcon size={12} className="shrink-0 text-[var(--ink-secondary)]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] text-[var(--ink-primary)]">
                          {entry.title}
                        </span>
                        <span className="block truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                          {entry.url}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {browserFavorites.length > 0 && (
              <section className="mt-5">
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <h3 className="text-[11.5px] font-medium text-[var(--ink-secondary)]">{translate("收藏夹")}</h3>
                  {browserFavorites.length > 5 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLibraryTab('favorites')
                        setConfirmClearHistory(false)
                        setLibraryNotice(null)
                        setLibraryOpen(true)
                      }}
                      className="text-[11px] text-[var(--accent-link)] hover:underline"
                    >{(translate("全部") + " ")}{browserFavorites.length}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {browserFavorites.slice(0, 5).map((favorite) => (
                    <button
                      key={favorite.id}
                      type="button"
                      onClick={() => commitUrl(favorite.url)}
                      disabled={agentLocked}
                      title={favorite.url}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Star
                        size={11}
                        strokeWidth={1.6}
                        className="shrink-0 fill-current text-[var(--warning)]"
                      />
                      <span className="truncate">{favorite.title}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

          </div>
        </div>
      ) : isElectronRuntime ? (
        <div className="relative min-h-0 flex-1 bg-[var(--bg-canvas)]">
          <div ref={containerRef} className="browser-page-frame h-full w-full" />
          {certificateError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-[var(--bg-canvas)] p-5">
              <div className="w-full max-w-[420px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
                <div className="flex items-start gap-3">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--warning-bg)] text-[var(--warning-ink)]">
                    <ShieldAlert size={18} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-[var(--ink-primary)]">{translate("此连接不是私密连接")}</div>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">{translate("目标站点的 HTTPS 证书无效或不受信任。继续访问可能泄露数据，请确认这是可信的内部系统。")}</p>
                  </div>
                </div>
                <div className="mt-3 break-all rounded-lg bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                  {certificateError.url}
                </div>
                {certificateError.errorDescription && (
                  <div className="mt-1.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    {certificateError.errorDescription}
                  </div>
                )}
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleDismissCertificateError}
                    disabled={agentLocked}
                    className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                  >{translate("返回")}</button>
                  <button
                    type="button"
                    onClick={() => void handleContinueUnsafeCertificate()}
                    disabled={agentLocked}
                    className="inline-flex h-8 items-center justify-center rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
                  >{translate("继续访问（不安全）")}</button>
                </div>
              </div>
            </div>
          )}
          {agentLocked && (
            <div
              ref={lockOverlayRef}
              tabIndex={-1}
              role="status"
              aria-live="polite"
              aria-label={translate("Agent 正在操作网页，已暂时锁定用户操作")}
              onKeyDown={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onMouseDown={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onDragStart={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onWheel={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              className="browser-agent-lock-overlay absolute inset-0 z-30 cursor-not-allowed select-none bg-transparent outline-none"
            >
              <div className="browser-agent-lock-ring" />
              <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
                <div
                  className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/95 px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] backdrop-blur"
                  style={{ boxShadow: 'var(--shadow-popover)' }}
                >
                  <ActivityRingIcon size={12} className="shrink-0 text-[var(--accent-link)]" />
                  <span className="truncate">
                    {agentControl?.label
                      ? translate("Agent 正在操作网页 · {0}", { 0: agentControl.label })
                      : translate("Agent 正在操作网页")}
                  </span>
                  <span className="hidden shrink-0 text-[var(--ink-secondary)] @[360px]:inline">{translate("用户操作已锁定")}</span>
                  <button
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      void handleInterruptAgentControl()
                    }}
                    className="pointer-events-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-[var(--btn-solid-bg)] px-2 text-[11.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                  >
                    <span className="h-2 w-2 rounded-[2px] bg-current" aria-hidden="true" />
                    <span>{translate("中断占用")}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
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
