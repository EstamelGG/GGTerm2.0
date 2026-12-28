import { translate } from '@shared/i18n'
import { useI18n } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getHostAccounts,
  getDefaultHostJumpChain,
  getDefaultHostAddress
} from '@shared/host-utils'
import type { HostFolder, HostRecord } from '@shared/types'
import { getBridge } from '../state/bridge'
import {
  getShellPaneSnapshot,
  isShellPaneClosed,
  markShellPaneActive,
  saveShellPaneSnapshot,
  updateShellPaneSnapshot,
  type ShellPaneStatus
} from '../state/shell-sessions'
import {
  getOrCreateShellTerminal,
  observeTerminal,
  type CachedShellTerminal
} from '../state/shell-terminals'
import {
  createShellConnectionAttemptId,
  isNetworkRelatedShellFailure,
  ShellConnectionProgressTracker
} from '../utils/shell-connection-progress'
import {
  buildShellRouteOptions,
  describeShellRouteDetail,
  type ShellRouteOption
} from '../utils/shell-routes'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  RefreshIcon,
  TerminalPromptIcon
} from './Icons'
import { RemoteShellQuickConnect } from './RemoteShellQuickConnect'

interface ShellPaneProps {
  paneKey: string
  mode: 'remote' | 'local'
  hosts?: HostRecord[]
  allHosts?: HostRecord[]
  activeHostId?: string | null
  localDirs?: string[]
  folders?: HostFolder[]
  preferredHostIds?: string[]
  isActive?: boolean
  onBeforeUserInput?: () => Promise<unknown> | unknown
  onBeforeRemoteConnect?: (hostId: string) => Promise<boolean> | boolean
  onSelectHost?: (hostId: string) => void
}

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 30
const REMOTE_ROUTE_STORAGE_PREFIX = 'ggterm:remote-shell-route:'
const SHELL_LATENCY_POLL_INTERVAL_MS = 5_000

function readRememberedRoute(hostId: string | undefined): string {
  if (!hostId) return ''
  try {
    return window.localStorage.getItem(`${REMOTE_ROUTE_STORAGE_PREFIX}${hostId}`) ?? ''
  } catch {
    return ''
  }
}

function rememberRoute(hostId: string, routeId: string): void {
  try {
    window.localStorage.setItem(`${REMOTE_ROUTE_STORAGE_PREFIX}${hostId}`, routeId)
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function clampCols(value: number): number {
  return Math.max(20, Math.min(240, Math.round(value)))
}

function clampRows(value: number): number {
  return Math.max(5, Math.min(80, Math.round(value)))
}

function ConnectionDetail({ phase }: { phase: string | null }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!phase) return
    const started = Date.now()
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [phase])
  return (
    <p className="mt-1 break-words text-[11.5px] text-[var(--ink-secondary)]">
      {phase ?? translate("正在建立终端会话，请稍候")}
      {seconds > 0 && <span aria-live="off">{translate(" · 已等待 {0} 秒", { 0: seconds })}</span>}
    </p>
  )
}

export function ShellPane({
  paneKey,
  mode,
  hosts = [],
  allHosts = [],
  activeHostId = null,
  localDirs = [],
  folders = [],
  preferredHostIds = [],
  isActive = true,
  onBeforeUserInput,
  onBeforeRemoteConnect,
  onSelectHost
}: ShellPaneProps) {
  const { language } = useI18n()
  const cachedSnapshot = useMemo(() => getShellPaneSnapshot(paneKey), [paneKey])
  const rememberedStatus: ShellPaneStatus =
    cachedSnapshot?.status === 'connecting'
      ? 'closed'
      : cachedSnapshot?.status ?? 'idle'
  const rememberedNetworkRelatedFailure =
    cachedSnapshot?.status === 'connecting'
      ? true
      : cachedSnapshot?.networkRelatedFailure ?? false
  const [selectedHostId, setSelectedHostId] = useState<string>(
    cachedSnapshot?.selectedHostId ?? activeHostId ?? ''
  )
  const activeHost =
    mode === 'remote'
      ? (hosts.find((h) => h.id === (activeHostId || selectedHostId)) ?? null)
      : null
  const hasTerminalSurface = mode === 'local' || Boolean(activeHost)

  const availableAccounts = useMemo(
    () => (activeHost ? getHostAccounts(activeHost) : []),
    [activeHost]
  )

  const defaultJumpChain = useMemo(
    () => (activeHost ? getDefaultHostJumpChain(activeHost) : undefined),
    [activeHost]
  )

  const defaultRouteId = useMemo(() => {
    if (!activeHost) return ''
    return defaultJumpChain
      ? `jump:${defaultJumpChain.id}`
      : `direct:${getDefaultHostAddress(activeHost).id}`
  }, [activeHost, defaultJumpChain])

  const rememberedRouteId = useMemo(
    () => readRememberedRoute(activeHost?.id),
    [activeHost?.id]
  )

  const routeOptions = useMemo<ShellRouteOption[]>(
    () =>
      activeHost
        ? buildShellRouteOptions(activeHost, allHosts, hosts, defaultRouteId)
        : [],
    [activeHost, allHosts, hosts, defaultRouteId, language]
  )

  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    cachedSnapshot?.selectedAccountId ?? ''
  )
  const [selectedRouteId, setSelectedRouteId] = useState<string>(
    cachedSnapshot?.selectedRouteId ?? ''
  )
  const [selectedDir, setSelectedDir] = useState<string>(
    cachedSnapshot?.selectedDir ?? localDirs[0] ?? '~'
  )
  const [sessionId, setSessionId] = useState<string | null>(
    cachedSnapshot?.sessionId ?? null
  )
  const [sessionStatus, setSessionStatus] = useState<ShellPaneStatus>(
    rememberedStatus
  )
  const [sessionError, setSessionError] = useState<string | null>(
    cachedSnapshot?.error ?? null
  )
  const [networkRelatedFailure, setNetworkRelatedFailure] = useState(
    rememberedNetworkRelatedFailure
  )
  const [connectionPhase, setConnectionPhase] = useState<string | null>(null)
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null)
  const [connectionEnabled, setConnectionEnabled] = useState(true)
  const [connectionStoppedByUser, setConnectionStoppedByUser] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)
  const [shellLatencyMs, setShellLatencyMs] = useState<number | null>(null)
  const [shellLatencyUnavailable, setShellLatencyUnavailable] = useState(false)

  const bridge = useMemo(() => getBridge(), [])
  const isElectronRuntime = bridge.getPlatform() !== 'web'
  const terminalWrapperRef = useRef<HTMLDivElement>(null)
  const cachedTerminalRef = useRef<CachedShellTerminal | null>(null)
  const sessionIdRef = useRef<string | null>(cachedSnapshot?.sessionId ?? null)
  const mountedRef = useRef(true)
  const connectGenerationRef = useRef(0)
  const connectionProgressRef = useRef<ShellConnectionProgressTracker | null>(null)
  if (!connectionProgressRef.current) {
    connectionProgressRef.current = new ShellConnectionProgressTracker()
  }
  const lastTargetKeyRef = useRef<string | null>(cachedSnapshot?.targetKey ?? null)
  const restoredTargetKeyRef = useRef<string | null>(cachedSnapshot?.targetKey ?? null)
  const lastPushedSizeRef = useRef('')
  const onBeforeUserInputRef = useRef(onBeforeUserInput)
  onBeforeUserInputRef.current = onBeforeUserInput
  const userInputStartedRef = useRef(false)
  const userInputPendingRef = useRef<Promise<void> | null>(null)
  const sessionStatusRef = useRef<ShellPaneStatus>(sessionStatus)
  sessionStatusRef.current = sessionStatus

  useEffect(() => {
    setShellLatencyMs(null)
    setShellLatencyUnavailable(false)
    if (
      !isElectronRuntime ||
      mode !== 'remote' ||
      sessionStatus !== 'connected' ||
      !sessionId
    ) {
      return
    }
    let cancelled = false
    let inFlight = false
    const measure = async () => {
      if (cancelled || inFlight || document.hidden) return
      inFlight = true
      try {
        const result = await bridge.measureShellLatency(sessionId)
        if (cancelled) return
        if (
          result.ok &&
          typeof result.latencyMs === 'number' &&
          Number.isFinite(result.latencyMs)
        ) {
          setShellLatencyMs(Math.max(0, Math.round(result.latencyMs)))
          setShellLatencyUnavailable(false)
        } else {
          setShellLatencyMs(null)
          setShellLatencyUnavailable(true)
        }
      } catch {
        if (!cancelled) {
          setShellLatencyMs(null)
          setShellLatencyUnavailable(true)
        }
      } finally {
        inFlight = false
      }
    }
    void measure()
    const timer = window.setInterval(() => {
      void measure()
    }, SHELL_LATENCY_POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [bridge, isElectronRuntime, mode, sessionId, sessionStatus])

  useEffect(() => {
    if (availableAccounts.length === 0) {
      setSelectedAccountId('')
      return
    }
    if (!availableAccounts.some((a) => a.id === selectedAccountId)) {
      const def = availableAccounts.find((a) => a.isDefault) ?? availableAccounts[0]!
      setSelectedAccountId(def.id)
    }
  }, [availableAccounts, selectedAccountId])

  useEffect(() => {
    if (routeOptions.length === 0) {
      setSelectedRouteId('')
      return
    }
    if (!routeOptions.some((r) => r.id === selectedRouteId)) {
      const fallback = routeOptions.some((r) => r.id === rememberedRouteId)
        ? rememberedRouteId
        : routeOptions.some((r) => r.id === defaultRouteId)
          ? defaultRouteId
          : routeOptions[0]!.id
      setSelectedRouteId(fallback)
    }
  }, [routeOptions, selectedRouteId, rememberedRouteId, defaultRouteId])

  useEffect(() => {
    if (localDirs.length > 0 && !localDirs.includes(selectedDir)) {
      setSelectedDir(localDirs[0]!)
    } else if (localDirs.length === 0 && selectedDir !== '~') {
      setSelectedDir('~')
    }
  }, [localDirs, selectedDir])

  const activeAccount =
    availableAccounts.find((a) => a.id === selectedAccountId) ??
    availableAccounts.find((a) => a.isDefault) ??
    availableAccounts[0] ??
    null
  const activeRoute =
    routeOptions.find((r) => r.id === selectedRouteId) ??
    routeOptions.find((r) => r.id === rememberedRouteId) ??
    routeOptions.find((r) => r.id === defaultRouteId) ??
    routeOptions[0] ??
    null

  const targetKey =
    mode === 'remote'
      ? `remote:${activeHost?.id ?? 'none'}:${activeAccount?.id ?? 'def'}:${activeRoute?.id ?? 'def'}`
      : `local:${selectedDir}`

  useEffect(() => {
    mountedRef.current = true
    markShellPaneActive(paneKey)
    return () => {
      mountedRef.current = false
    }
  }, [paneKey])

  useEffect(() => {
    saveShellPaneSnapshot({
      paneKey,
      mode,
      targetKey,
      sessionId,
      status: sessionStatus,
      error: sessionError,
      networkRelatedFailure,
      selectedHostId,
      selectedAccountId,
      selectedRouteId,
      selectedDir
    })
  }, [
    paneKey,
    mode,
    targetKey,
    sessionId,
    sessionStatus,
    sessionError,
    networkRelatedFailure,
    selectedHostId,
    selectedAccountId,
    selectedRouteId,
    selectedDir
  ])

  const copyTerminalText = async (text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Clipboard permissions may be unavailable in some environments.
    }
  }

  const pasteIntoTerminal = async () => {
    const entry = cachedTerminalRef.current
    if (!entry) return
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return
      entry.term.paste(text)
      entry.term.focus()
    } catch {
      // Clipboard permissions may be unavailable in some environments.
    }
  }

  const currentTerminalSize = (): { cols: number; rows: number } => {
    const term = cachedTerminalRef.current?.term
    return {
      cols: clampCols(term?.cols ?? DEFAULT_COLS),
      rows: clampRows(term?.rows ?? DEFAULT_ROWS)
    }
  }

  useEffect(() => {
    if (!isElectronRuntime) return
    const wrapper = terminalWrapperRef.current
    if (!wrapper) return

    const entry = getOrCreateShellTerminal(paneKey, wrapper)
    cachedTerminalRef.current = entry
    lastPushedSizeRef.current = ''
    let disposed = false
    const pushSize = () => {
      const currentSessionId = sessionIdRef.current
      if (!currentSessionId || disposed) return
      const cols = clampCols(entry.term.cols)
      const rows = clampRows(entry.term.rows)
      const signature = `${currentSessionId}:${cols}x${rows}`
      if (lastPushedSizeRef.current === signature) return
      lastPushedSizeRef.current = signature
      void bridge
        .resizeShellSession({ sessionId: currentSessionId, cols, rows })
        .catch(() => {})
    }

    const stopObserving = observeTerminal(entry)
    pushSize()
    const frame = requestAnimationFrame(() => {
      if (!isActive || !document.hasFocus()) return
      const activeEl = document.activeElement
      if (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement) return
      entry.term.focus()
    })

    const dataDisposable = entry.term.onData((data) => {
      const writeNow = () => {
        const currentSessionId = sessionIdRef.current
        if (!currentSessionId) return
        void bridge
          .writeShellSession({ sessionId: currentSessionId, data })
          .catch(() => {})
      }
      if (!userInputStartedRef.current && onBeforeUserInputRef.current) {
        if (!userInputPendingRef.current) {
          userInputPendingRef.current = Promise.resolve()
            .then(() => onBeforeUserInputRef.current?.())
            .then(
              () => undefined,
              () => undefined
            )
            .then(() => {
              userInputStartedRef.current = true
              userInputPendingRef.current = null
            })
        }
        void userInputPendingRef.current.then(writeNow)
        return
      }
      writeNow()
    })
    const resizeDisposable = entry.term.onResize(() => pushSize())

    entry.term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return true
      const key = event.key.toLowerCase()
      if (key === 'c') {
        if (entry.term.hasSelection()) {
          event.preventDefault()
          void copyTerminalText(entry.term.getSelection())
          return false
        }
        if (event.metaKey && !event.ctrlKey) return false
        return true
      }
      if (key === 'v') {
        event.preventDefault()
        void pasteIntoTerminal()
        return false
      }
      return true
    })

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      stopObserving()
      dataDisposable.dispose()
      resizeDisposable.dispose()
      if (entry.host.parentElement === wrapper) {
        wrapper.removeChild(entry.host)
      }
      if (cachedTerminalRef.current === entry) {
        cachedTerminalRef.current = null
      }
    }
  }, [bridge, isElectronRuntime, paneKey, hasTerminalSurface])

  useEffect(() => {
    if (!isElectronRuntime) return
    return bridge.onShellRemoteProgress((event) => {
      const phase = connectionProgressRef.current?.phase(event)
      if (phase) setConnectionPhase(phase)
      const notice = connectionProgressRef.current?.retry(event)
      if (notice) setConnectionNotice(notice)
    })
  }, [bridge, isElectronRuntime])

  useEffect(() => {
    const targetChanged =
      lastTargetKeyRef.current !== null && lastTargetKeyRef.current !== targetKey
    lastTargetKeyRef.current = targetKey

    const previousId = sessionIdRef.current
    if (targetChanged && previousId) {
      sessionIdRef.current = null
      setSessionId(null)
      updateShellPaneSnapshot(paneKey, { sessionId: null })
      void bridge.closeShellSession(previousId).catch(() => {})
    }

    if (targetChanged) {
      const term = cachedTerminalRef.current?.term
      if (term) term.reset()
      lastPushedSizeRef.current = ''
      userInputStartedRef.current = false
      userInputPendingRef.current = null
      setConnectionNotice(null)
      setConnectionStoppedByUser(false)
      setNetworkRelatedFailure(false)
    }

    if (mode === 'remote' && (!activeHost || !activeAccount || !activeRoute)) {
      setSessionStatus('idle')
      return
    }
    if (!isElectronRuntime) {
      setSessionStatus('idle')
      return
    }

    if (!connectionEnabled) {
      if (targetChanged) {
        setConnectionEnabled(true)
        return
      }
      setSessionStatus(sessionIdRef.current ? 'connected' : 'closed')
      return
    }

    if (
      !targetChanged &&
      retryNonce === 0 &&
      restoredTargetKeyRef.current === targetKey
    ) {
      if (sessionIdRef.current) setSessionStatus('connected')
      return
    }

    if (!targetChanged && sessionIdRef.current) {
      setSessionStatus('connected')
      return
    }

    let cancelled = false
    let startTimer: number | null = null
    const generation = ++connectGenerationRef.current
    const attemptId = createShellConnectionAttemptId(paneKey)
    setSessionError(null)
    setNetworkRelatedFailure(false)
    setConnectionPhase(null)
    setSessionStatus('connecting')
    setSessionId(null)

    const connect = async () => {
      if (cancelled || generation !== connectGenerationRef.current) return
      if (mode === 'remote' && activeHost && activeRoute) {
        const notice = connectionProgressRef.current?.start(
          attemptId,
          `${activeHost.alias} · ${activeRoute.addressLabel}(${activeRoute.hostname}:${activeRoute.port}) · ${activeRoute.routeName}`
        )
        if (notice) setConnectionNotice(notice)
      }
      const size = currentTerminalSize()
      try {
        const result =
          mode === 'remote' && activeHost && activeAccount && activeRoute
            ? await bridge.startRemoteShell({
                hostId: activeHost.id,
                addressId: activeRoute.address.id,
                accountId: activeAccount.id,
                jumpChainId: activeRoute.kind === 'jump' ? activeRoute.targetId : undefined,
                direct: activeRoute.kind === 'direct',
                attemptId,
                cols: size.cols,
                rows: size.rows
              })
            : await bridge.startLocalShell({
                cwd: selectedDir && selectedDir !== '~' ? selectedDir : undefined,
                cols: size.cols,
                rows: size.rows
              })

        if (cancelled || generation !== connectGenerationRef.current) {
          connectionProgressRef.current?.clear(attemptId)
          setConnectionNotice(null)
          if (result.ok && result.sessionId) {
            void bridge.closeShellSession(result.sessionId).catch(() => {})
          }
          return
        }
        if (!result.ok || !result.sessionId) {
          connectionProgressRef.current?.clear(attemptId)
          setConnectionNotice(null)
          const message = result.error ?? translate("无法启动终端会话")
          setNetworkRelatedFailure(
            mode === 'remote' && isNetworkRelatedShellFailure(result.failure)
          )
          setSessionStatus('error')
          setSessionError(message)
          return
        }

        connectionProgressRef.current?.clear(attemptId)
        setConnectionNotice(null)
        setNetworkRelatedFailure(false)
        sessionIdRef.current = result.sessionId
        lastPushedSizeRef.current = ''
        setSessionId(result.sessionId)
        setSessionStatus('connected')
        if (mode === 'remote' && activeHost && activeRoute) {
          rememberRoute(activeHost.id, activeRoute.id)
        }
        const term = cachedTerminalRef.current?.term
        if (term) {
          const cols = clampCols(term.cols)
          const rows = clampRows(term.rows)
          lastPushedSizeRef.current = `${result.sessionId}:${cols}x${rows}`
          void bridge
            .resizeShellSession({ sessionId: result.sessionId, cols, rows })
            .catch(() => {})
        }
      } catch (error) {
        connectionProgressRef.current?.clear(attemptId)
        setConnectionNotice(null)
        if (cancelled || generation !== connectGenerationRef.current) return
        const message = error instanceof Error ? error.message : translate("无法启动终端会话")
        setNetworkRelatedFailure(false)
        setSessionStatus('error')
        setSessionError(message)
      }
    }

    startTimer = window.setTimeout(() => {
      startTimer = null
      void connect()
    }, 0)

    return () => {
      cancelled = true
      if (startTimer !== null) {
        window.clearTimeout(startTimer)
        startTimer = null
      }
      connectionProgressRef.current?.clear(attemptId)
      queueMicrotask(() => {
        if (
          !mountedRef.current &&
          !sessionIdRef.current &&
          !isShellPaneClosed(paneKey) &&
          sessionStatusRef.current === 'connecting'
        ) {
          updateShellPaneSnapshot(paneKey, {
            status: 'closed',
            error: null,
            networkRelatedFailure: true
          })
        }
      })
    }
  }, [bridge, connectionEnabled, isElectronRuntime, mode, retryNonce, targetKey])

  useEffect(() => {
    const entry = cachedTerminalRef.current
    if (!sessionId || !entry) return
    let cancelled = false
    const active = () => !cancelled && sessionIdRef.current === sessionId
    let cancelVisibilityWait: (() => void) | null = null
    const waitUntilVisible = () =>
      new Promise<void>((resolve) => {
        if (!document.hidden) {
          resolve()
          return
        }
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          document.removeEventListener('visibilitychange', onVisibilityChange)
          if (cancelVisibilityWait === finish) cancelVisibilityWait = null
          resolve()
        }
        const onVisibilityChange = () => {
          if (!document.hidden) finish()
        }
        cancelVisibilityWait = finish
        document.addEventListener('visibilitychange', onVisibilityChange)
      })

    const readOutput = async () => {
      try {
        while (active()) {
          if (document.hidden) {
            await waitUntilVisible()
            if (!active()) return
            continue
          }
          // A read consumes bytes. Keep the in-flight read on the cached terminal
          // so switching tabs cannot discard a chunk or start a second reader.
          if (entry.pendingRead?.sessionId !== sessionId) {
            entry.pendingRead = {
              sessionId,
              result: bridge.readShellSession({ sessionId, waitMs: 1000, maxChars: 250_000 })
            }
          }
          const { ok, output, closed, error } = await entry.pendingRead.result
          if (!active()) return
          entry.pendingRead = undefined
          if (!ok) throw new Error(error ?? translate("读取终端输出失败"))
          if (output) {
            await new Promise<void>((resolve) => entry.term.write(output, resolve))
          }
          if (closed && active()) {
            sessionIdRef.current = null
            setSessionId(null)
            setNetworkRelatedFailure(true)
            setSessionStatus('closed')
            return
          }
        }
      } catch (error) {
        if (!active()) return
        entry.pendingRead = undefined
        const message = error instanceof Error ? error.message : translate("读取终端输出失败")
        sessionIdRef.current = null
        setSessionId(null)
        setNetworkRelatedFailure(true)
        setSessionStatus('error')
        setSessionError(message)
      }
    }

    void readOutput()
    return () => {
      cancelled = true
      cancelVisibilityWait?.()
    }
  }, [bridge, sessionId])

  if (mode === 'remote' && !activeHost) {
    return (
      <RemoteShellQuickConnect
        hosts={hosts}
        folders={folders}
        preferredHostIds={preferredHostIds}
        onConnect={async (hostId) => {
          const allowed = await onBeforeRemoteConnect?.(hostId)
          if (allowed === false) return
          setSelectedHostId(hostId)
          onSelectHost?.(hostId)
        }}
      />
    )
  }

  const handleCancelConnection = () => {
    setConnectionNotice(null)
    setSessionError(null)
    setConnectionStoppedByUser(true)
    setNetworkRelatedFailure(true)
    setConnectionEnabled(false)
    setSessionStatus('closed')
  }

  const handleReconnect = () => {
    setSessionError(null)
    setConnectionNotice(null)
    setConnectionStoppedByUser(false)
    setNetworkRelatedFailure(false)
    setConnectionEnabled(true)
    setRetryNonce((value) => value + 1)
  }

  const routeDetail =
    mode === 'remote' && activeHost && activeRoute
      ? describeShellRouteDetail(activeRoute, allHosts.length > 0 ? allHosts : hosts)
      : ''
  const routeKindLabel = activeRoute?.kind === 'jump' ? translate("跳板") : translate("直连")
  const latencyLabel =
    sessionStatus === 'connected'
      ? shellLatencyMs !== null
        ? translate("延时 {0} ms", { 0: shellLatencyMs })
        : shellLatencyUnavailable
          ? translate("延时 —")
          : translate("测量中…")
      : sessionStatus === 'connecting'
        ? translate("连接中…")
        : sessionStatus === 'error'
          ? translate("连接失败")
          : sessionStatus === 'closed'
            ? translate("已断开")
            : translate("未连接")
  const latencyDotClass =
    sessionStatus === 'connected'
      ? shellLatencyMs !== null
        ? 'bg-[var(--status-ok-dot)]'
        : 'bg-[var(--status-warn-dot)]'
      : sessionStatus === 'connecting'
        ? 'bg-[var(--status-warn-dot)]'
        : sessionStatus === 'error'
          ? 'bg-[var(--status-err-dot)]'
          : 'bg-[var(--term-muted)]'

  return (
    <div
      data-shell-surface="true"
      className="relative flex h-full min-h-0 flex-col bg-[var(--term-bg)] text-[var(--term-ink)]"
    >
      {mode === 'remote' && activeHost && activeRoute && (
        <div
          role="group"
          aria-label={translate("远程 Shell 连接信息")}
          className="flex h-7 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] bg-[var(--bg-elevated)] px-3 text-[11.5px]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex h-[18px] shrink-0 items-center rounded-md bg-[var(--bg-subtle)] px-1.5 font-mono text-[10px] font-semibold text-[var(--ink-secondary)]">
              {routeKindLabel}
            </span>
            <span
              title={`${routeKindLabel} ${routeDetail}`}
              className="min-w-0 truncate font-mono text-[var(--ink-secondary)]"
            >
              {routeDetail}
            </span>
          </div>
          <div
            title={latencyLabel}
            className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[var(--ink-secondary)]"
          >
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${latencyDotClass}`} />
            <span>{latencyLabel}</span>
          </div>
        </div>
      )}
      {isElectronRuntime ? (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--term-bg)]">
          <div
            ref={terminalWrapperRef}
            className="h-full w-full px-3 py-2.5"
          />
          {(sessionStatus === 'connecting' ||
            sessionStatus === 'error' ||
            sessionStatus === 'closed') && (
            <div
              role="status"
              aria-live="polite"
              className="lightweight-dialog-overlay absolute inset-0 z-20 flex items-center justify-center overflow-y-auto px-5 py-6 backdrop-blur-[2px]"
              style={{
                backgroundColor:
                  'color-mix(in srgb, var(--term-bg) 84%, transparent)'
              }}
            >
              <div
                key={sessionStatus}
                className="lightweight-dialog-panel flex w-full max-w-[360px] flex-col items-center rounded-2xl border border-[var(--term-border)] bg-[var(--bg-elevated)] px-5 py-5 text-center"
                style={{ boxShadow: 'var(--shadow-popover)' }}
              >
                {sessionStatus === 'connecting' ? (
                  <>
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
                      <ActivityRingIcon size={18} />
                    </span>
                    <p className="mt-3 max-w-full break-words text-[13px] font-medium leading-relaxed text-[var(--ink-primary)]">
                      {connectionNotice ??
                        (mode === 'remote' ? translate("正在连接远程终端…") : translate("正在启动本地终端…"))}
                    </p>
                    <ConnectionDetail key={connectionPhase} phase={connectionPhase} />
                    <button
                      type="button"
                      onClick={handleCancelConnection}
                      className="mt-4 h-8 rounded-lg bg-[var(--bg-subtle)] px-3.5 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >{translate("取消连接")}</button>
                  </>
                ) : sessionStatus === 'error' ? (
                  <>
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--status-err-bg)] text-[var(--status-err-ink)]">
                      <AlertCircleIcon size={18} />
                    </span>
                    <h2 className="mt-3 text-[13.5px] font-semibold text-[var(--ink-primary)]">{translate("连接失败")}</h2>
                    <p className="mt-1.5 max-h-28 w-full select-text overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-left text-[12px] leading-relaxed text-[var(--status-err-ink)]">
                      {sessionError ?? translate("无法建立终端连接")}
                    </p>
                    {!networkRelatedFailure && (
                      <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">{translate("请先检查账号、密钥或连接配置，再手动重新连接。")}</p>
                    )}
                    <button
                      type="button"
                      onClick={handleReconnect}
                      className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                    >
                      <RefreshIcon size={11} />{translate("重新连接")}</button>
                  </>
                ) : (
                  <>
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <TerminalPromptIcon size={18} />
                    </span>
                    <h2 className="mt-3 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                      {connectionStoppedByUser ? translate("连接已取消") : translate("会话已断开")}
                    </h2>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                      {connectionStoppedByUser
                        ? translate("连接尝试已取消，可以随时重新连接。")
                        : networkRelatedFailure
                          ? translate("终端会话已断开，可以重新连接继续使用。")
                          : translate("终端会话已由你关闭，当前保持断开状态。")}
                    </p>
                    <button
                      type="button"
                      onClick={handleReconnect}
                      className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                    >
                      <RefreshIcon size={11} />{translate("重新连接")}</button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-[var(--term-muted)]">{translate("浏览器预览模式不支持启动真实终端，请在 Electron 桌面端使用。")}</div>
      )}
    </div>
  )
}
