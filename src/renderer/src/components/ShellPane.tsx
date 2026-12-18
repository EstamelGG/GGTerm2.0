import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getAllowedHostAccounts,
  getDefaultHostJumpChain,
  getDefaultHostAddress,
  getHostAddresses,
  getHostJumpChains
} from '@shared/host-utils'
import type { HostAddress, HostFolder, HostRecord } from '@shared/types'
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
  readTerminalTheme,
  type CachedShellTerminal
} from '../state/shell-terminals'
import { ActivityRingIcon, HostNodeIcon, TerminalPromptIcon } from './Icons'
import { RemoteShellQuickConnect } from './RemoteShellQuickConnect'
import { Select, type SelectOption } from './Select'

interface ShellRouteOption {
  id: string
  label: string
  detail: string
  sublabel: string
  address: HostAddress
  hopHostIds: string[]
  hostname: string
  port: number
}

interface ShellPaneProps {
  paneKey: string
  mode: 'remote' | 'local'
  hosts?: HostRecord[]
  allHosts?: HostRecord[]
  activeHostId?: string | null
  hostAccountScope?: Record<string, string[]>
  localDirs?: string[]
  folders?: HostFolder[]
  preferredHostIds?: string[]
  onBeforeUserInput?: () => Promise<unknown> | unknown
  onSelectHost?: (hostId: string) => void
}

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 30
const REMOTE_ROUTE_STORAGE_PREFIX = 'ggterm:remote-shell-route:'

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

export function ShellPane({
  paneKey,
  mode,
  hosts = [],
  allHosts = [],
  activeHostId = null,
  hostAccountScope,
  localDirs = [],
  folders = [],
  preferredHostIds = [],
  onBeforeUserInput,
  onSelectHost
}: ShellPaneProps) {
  const cachedSnapshot = useMemo(() => getShellPaneSnapshot(paneKey), [paneKey])
  const [selectedHostId, setSelectedHostId] = useState<string>(
    cachedSnapshot?.selectedHostId ?? activeHostId ?? ''
  )
  const activeHost =
    mode === 'remote'
      ? (hosts.find((h) => h.id === (activeHostId || selectedHostId)) ?? null)
      : null
  const hasTerminalSurface = mode === 'local' || Boolean(activeHost)

  const availableAccounts = useMemo(
    () => (activeHost ? getAllowedHostAccounts(activeHost, hostAccountScope) : []),
    [activeHost, hostAccountScope]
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

  const routeOptions = useMemo<ShellRouteOption[]>(() => {
    if (!activeHost) return []
    const hostMap = new Map((allHosts.length > 0 ? allHosts : hosts).map((h) => [h.id, h.alias]))
    const addrs = getHostAddresses(activeHost)
    const defaultAddr = getDefaultHostAddress(activeHost)
    const orderedAddrs = [defaultAddr, ...addrs.filter((a) => a.id !== defaultAddr.id)]
    const addrMap = new Map(addrs.map((a) => [a.id, a]))
    const list: ShellRouteOption[] = orderedAddrs.map((addr) => {
      const routeId = `direct:${addr.id}`
      return {
        id: routeId,
        label: `直连 · ${addr.label || addr.hostname}`,
        detail: `${addr.hostname}:${addr.port}`,
        sublabel: `${routeId === defaultRouteId ? '默认 · ' : ''}${addr.hostname}:${addr.port}`,
        address: addr,
        hopHostIds: [],
        hostname: addr.hostname,
        port: addr.port
      }
    })
    for (const chain of getHostJumpChains(activeHost)) {
      const targetAddr = addrMap.get(chain.addressId) ?? defaultAddr
      const hops = chain.hopHostIds.map((id) => hostMap.get(id) ?? id).join(' → ')
      const routeDetail = `${hops ? `${hops} → ` : ''}${targetAddr.hostname}:${targetAddr.port}`
      const routeId = `jump:${chain.id}`
      list.push({
        id: routeId,
        label: `${chain.name} (${hops || '直连'} → ${targetAddr.label || targetAddr.hostname})`,
        detail: routeDetail,
        sublabel: `${routeId === defaultRouteId ? '默认 · ' : ''}${routeDetail}`,
        address: targetAddr,
        hopHostIds: chain.hopHostIds,
        hostname: targetAddr.hostname,
        port: targetAddr.port
      })
    }
    return list
  }, [activeHost, allHosts, hosts, defaultRouteId])

  const accountSelectOptions = useMemo<SelectOption[]>(
    () =>
      availableAccounts.map((acc) => ({
        value: acc.id,
        label: acc.username,
        sublabel: `${acc.isDefault ? '默认 · ' : ''}${acc.authMethod === 'password' ? '密码' : '私钥'}`
      })),
    [availableAccounts]
  )

  const routeSelectOptions = useMemo<SelectOption[]>(
    () =>
      routeOptions.map((route) => ({
        value: route.id,
        label: route.label,
        sublabel: route.sublabel
      })),
    [routeOptions]
  )

  const dirSelectOptions = useMemo<SelectOption[]>(
    () => localDirs.map((dir) => ({ value: dir, label: dir })),
    [localDirs]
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
    cachedSnapshot?.status ?? 'idle'
  )
  const [sessionError, setSessionError] = useState<string | null>(
    cachedSnapshot?.error ?? null
  )

  const bridge = useMemo(() => getBridge(), [])
  const isElectronRuntime = bridge.getPlatform() !== 'web'
  const terminalWrapperRef = useRef<HTMLDivElement>(null)
  const cachedTerminalRef = useRef<CachedShellTerminal | null>(null)
  const sessionIdRef = useRef<string | null>(cachedSnapshot?.sessionId ?? null)
  const mountedRef = useRef(true)
  const connectGenerationRef = useRef(0)
  const lastTargetKeyRef = useRef<string | null>(cachedSnapshot?.targetKey ?? null)
  const lastPushedSizeRef = useRef('')
  const onBeforeUserInputRef = useRef(onBeforeUserInput)
  onBeforeUserInputRef.current = onBeforeUserInput
  const userInputStartedRef = useRef(false)
  const userInputPendingRef = useRef<Promise<void> | null>(null)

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

  const fallbackRoute = useMemo(() => {
    if (!activeHost || !activeRoute) return null
    const defaultJumpRouteId = defaultJumpChain ? `jump:${defaultJumpChain.id}` : ''
    if (activeRoute.id.startsWith('direct:') && defaultJumpRouteId) {
      const jumpRoute = routeOptions.find((route) => route.id === defaultJumpRouteId)
      if (jumpRoute && jumpRoute.id !== activeRoute.id) return jumpRoute
    }
    if (activeRoute.id.startsWith('jump:') && activeHost) {
      const directRouteId = `direct:${getDefaultHostAddress(activeHost).id}`
      const directRoute = routeOptions.find((route) => route.id === directRouteId)
      if (directRoute && directRoute.id !== activeRoute.id) return directRoute
    }
    return routeOptions.find((route) => route.id !== activeRoute.id) ?? null
  }, [activeHost, activeRoute, defaultJumpChain, routeOptions])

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
      targetKey,
      sessionId,
      status: sessionStatus,
      error: sessionError,
      selectedHostId,
      selectedAccountId,
      selectedRouteId,
      selectedDir
    })
  }, [
    paneKey,
    targetKey,
    sessionId,
    sessionStatus,
    sessionError,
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

  const writeTerminalNotice = (text: string, color = '36') => {
    const term = cachedTerminalRef.current?.term
    if (!term) return
    term.writeln(`\r\n\x1b[${color}m${text}\x1b[0m`)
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
    let frame = 0

    const applyAppearance = () => {
      if (disposed) return
      const probe = document.createElement('span')
      probe.className = 'font-mono text-[13px]'
      probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;white-space:pre;'
      wrapper.appendChild(probe)
      const computed = window.getComputedStyle(probe)
      const fontSize = Number.parseFloat(computed.fontSize)
      if (Number.isFinite(fontSize) && fontSize > 0) {
        entry.term.options.fontSize = fontSize
      }
      if (computed.fontFamily) {
        entry.term.options.fontFamily = computed.fontFamily
      }
      probe.remove()
      entry.term.options.theme = readTerminalTheme()
    }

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

    const fitNow = () => {
      if (disposed || wrapper.clientWidth <= 0 || wrapper.clientHeight <= 0) return
      try {
        entry.fit.fit()
      } catch {
        // Fit can fail transiently while the drawer is animating.
      }
      pushSize()
    }

    const scheduleFit = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fitNow)
    }

    applyAppearance()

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

    const themeObserver = new MutationObserver(() => {
      applyAppearance()
      scheduleFit()
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'data-theme',
        'data-theme-preset',
        'data-accent',
        'data-font-size',
        'data-font-family',
        'data-custom-bg',
        'data-custom-ink'
      ]
    })

    scheduleFit()
    frame = requestAnimationFrame(() => {
      if (!disposed) {
        fitNow()
        entry.term.focus()
      }
    })

    const resizeObserver = new ResizeObserver(scheduleFit)
    resizeObserver.observe(wrapper)
    window.addEventListener('resize', scheduleFit)

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      themeObserver.disconnect()
      window.removeEventListener('resize', scheduleFit)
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
    }

    if (mode === 'remote' && (!activeHost || !activeAccount || !activeRoute)) {
      setSessionStatus('idle')
      return
    }
    if (!isElectronRuntime) {
      setSessionStatus('idle')
      return
    }

    if (!targetChanged && sessionIdRef.current) {
      setSessionStatus('connected')
      return
    }

    let cancelled = false
    const generation = ++connectGenerationRef.current
    setSessionError(null)
    setSessionStatus('connecting')
    setSessionId(null)
    if (mode === 'remote' && activeHost && activeRoute) {
      writeTerminalNotice(`正在连接 ${activeHost.alias} · ${activeRoute.label}`, '36')
    }
    const size = currentTerminalSize()

    const connect = async () => {
      try {
        const result =
          mode === 'remote' && activeHost && activeAccount && activeRoute
            ? await bridge.startRemoteShell({
                hostId: activeHost.id,
                addressId: activeRoute.address.id,
                accountId: activeAccount.id,
                jumpChainId: activeRoute.id.startsWith('jump:')
                  ? activeRoute.id.slice(5)
                  : undefined,
                direct: activeRoute.id.startsWith('direct:'),
                hostAccountScope,
                cols: size.cols,
                rows: size.rows
              })
            : await bridge.startLocalShell({
                cwd: selectedDir && selectedDir !== '~' ? selectedDir : undefined,
                cols: size.cols,
                rows: size.rows
              })

        if (cancelled || generation !== connectGenerationRef.current) {
          if (result.ok && result.sessionId) {
            if (!mountedRef.current && !isShellPaneClosed(paneKey)) {
              updateShellPaneSnapshot(paneKey, {
                targetKey,
                sessionId: result.sessionId,
                status: 'connected',
                error: null
              })
            } else {
              void bridge.closeShellSession(result.sessionId).catch(() => {})
            }
          } else if (!mountedRef.current && !isShellPaneClosed(paneKey)) {
            updateShellPaneSnapshot(paneKey, {
              targetKey,
              sessionId: null,
              status: 'error',
              error: result.error ?? '无法启动终端会话'
            })
          }
          return
        }
        if (!result.ok || !result.sessionId) {
          const message = result.error ?? '无法启动终端会话'
          setSessionStatus('error')
          setSessionError(message)
          writeTerminalNotice(`无法连接终端：${message}`, '31')
          return
        }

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
        if (cancelled || generation !== connectGenerationRef.current) return
        const message = error instanceof Error ? error.message : '无法启动终端会话'
        setSessionStatus('error')
        setSessionError(message)
        writeTerminalNotice(`无法连接终端：${message}`, '31')
      }
    }

    void connect()

    return () => {
      cancelled = true
    }
  }, [bridge, isElectronRuntime, mode, targetKey])

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    let timer: number | undefined

    const scheduleNext = (delay: number) => {
      if (cancelled) return
      timer = window.setTimeout(() => void poll(), delay)
    }

    const poll = async () => {
      if (cancelled) return
      let hadOutput = false
      try {
        const result = await bridge.readShellSession({
          sessionId,
          waitMs: 250,
          maxChars: 250_000
        })
        if (cancelled || sessionIdRef.current !== sessionId) return
        if (!result.ok) {
          const message = result.error ?? '读取终端输出失败'
          sessionIdRef.current = null
          setSessionId(null)
          setSessionStatus('error')
          setSessionError(message)
          writeTerminalNotice(`终端连接已断开：${message}`, '31')
          return
        }
        if (result.output) {
          hadOutput = true
          cachedTerminalRef.current?.term.write(result.output)
        }
        if (result.closed) {
          sessionIdRef.current = null
          setSessionId(null)
          setSessionStatus('closed')
          return
        }
      } catch (error) {
        if (cancelled || sessionIdRef.current !== sessionId) return
        const message = error instanceof Error ? error.message : '读取终端输出失败'
        sessionIdRef.current = null
        setSessionId(null)
        setSessionStatus('error')
        setSessionError(message)
        return
      }
      scheduleNext(hadOutput ? 16 : 80)
    }

    void poll()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [bridge, sessionId])

  if (mode === 'remote' && !activeHost) {
    return (
      <RemoteShellQuickConnect
        hosts={hosts}
        folders={folders}
        preferredHostIds={preferredHostIds}
        onConnect={(hostId) => {
          setSelectedHostId(hostId)
          onSelectHost?.(hostId)
        }}
      />
    )
  }

  const effectiveUsername = activeAccount?.username ?? activeHost?.username ?? 'ops'
  const sessionStatusLabel = !isElectronRuntime
    ? '仅桌面端'
    : sessionStatus === 'connecting'
      ? '连接中'
      : sessionStatus === 'connected'
        ? '已连接'
        : sessionStatus === 'closed'
          ? '已断开'
          : sessionStatus === 'error'
            ? '连接失败'
            : '未连接'

  const handleInterrupt = () => {
    const currentSessionId = sessionIdRef.current
    if (!currentSessionId) return
    void bridge
      .writeShellSession({ sessionId: currentSessionId, data: '\x03' })
      .catch(() => {})
    cachedTerminalRef.current?.term.focus()
  }

  return (
    <div
      data-shell-surface="true"
      className="relative flex h-full min-h-0 flex-col bg-[var(--term-bg)] text-[var(--term-ink)]"
    >
      <div className="flex shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-[var(--term-border)] bg-[var(--term-header-bg)] px-2.5 py-1.5 text-[12.5px]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {mode === 'remote' && activeHost ? (
            <>
              <span
                title={activeHost.alias}
                className="inline-flex min-w-[56px] flex-1 items-center gap-1 font-mono font-medium text-[var(--term-ink)]"
              >
                <HostNodeIcon size={12} className="shrink-0 text-[var(--term-muted)]" />
                <span className="truncate">{activeHost.alias}</span>
              </span>

              {availableAccounts.length > 1 ? (
                <Select
                  ariaLabel="登录账号"
                  value={activeAccount?.id ?? ''}
                  options={accountSelectOptions}
                  onChange={setSelectedAccountId}
                  size="xs"
                  variant="terminal"
                  mono
                  className="max-w-[96px] shrink-0"
                  minMenuWidth={150}
                />
              ) : (
                <span className="shrink-0 font-mono text-[12px] text-[var(--term-muted)]">
                  {effectiveUsername}
                </span>
              )}

              {routeOptions.length > 1 ? (
                <Select
                  ariaLabel="连接链路"
                  value={activeRoute?.id ?? ''}
                  options={routeSelectOptions}
                  onChange={setSelectedRouteId}
                  size="xs"
                  variant="terminal"
                  mono
                  menuLayout="stacked"
                  className="min-w-0 max-w-[180px] shrink"
                  minMenuWidth={260}
                />
              ) : (
                activeRoute && (
                  <span className="min-w-0 truncate font-mono text-[12px] text-[var(--term-muted)]">
                    {activeRoute.detail}
                  </span>
                )
              )}
            </>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[var(--term-ink)]">
              <TerminalPromptIcon size={12} className="shrink-0 text-[var(--term-muted)]" />
              {localDirs.length > 1 ? (
                <Select
                  ariaLabel="本地目录"
                  value={selectedDir}
                  options={dirSelectOptions}
                  onChange={setSelectedDir}
                  size="xs"
                  variant="terminal"
                  mono
                  className="min-w-0 flex-1"
                  minMenuWidth={220}
                />
              ) : (
                <span className="truncate">{selectedDir}</span>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isElectronRuntime && sessionStatus !== 'idle' && (
            <span
              title={sessionError ?? sessionStatusLabel}
              aria-label={sessionStatusLabel}
              className="inline-flex h-6 w-4 shrink-0 items-center justify-center"
            >
              {sessionStatus === 'connecting' ? (
                <ActivityRingIcon size={11} />
              ) : (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sessionStatus === 'connected'
                      ? 'bg-[var(--status-ok-dot)]'
                      : sessionStatus === 'error'
                        ? 'bg-[var(--status-err-dot)]'
                        : 'bg-[var(--term-muted)]'
                  }`}
                />
              )}
            </span>
          )}
          <button
            type="button"
            disabled={!sessionId || sessionStatus === 'connecting'}
            onClick={handleInterrupt}
            title="中断当前命令 (Ctrl+C)"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)] disabled:pointer-events-none disabled:opacity-35"
          >
            <span className="h-2 w-2 rounded-[2px] bg-current" aria-hidden="true" />
            <span>中断</span>
          </button>
        </div>
      </div>

      {sessionError && (
        <div className="flex shrink-0 items-start gap-2 border-b border-[var(--term-border)] bg-[var(--status-err-bg)] px-3 py-1.5 text-[12px] text-[var(--status-err-ink)]">
          <span className="min-w-0 flex-1 break-words">{sessionError}</span>
          {fallbackRoute && (
            <button
              type="button"
              onClick={() => setSelectedRouteId(fallbackRoute.id)}
              title={`切换到 ${fallbackRoute.label}`}
              className="shrink-0 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--term-ink)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {fallbackRoute.id.startsWith('jump:') ? '尝试跳板' : '尝试直连'}
            </button>
          )}
        </div>
      )}

      {isElectronRuntime ? (
        <div
          ref={terminalWrapperRef}
          className="relative min-h-0 flex-1 overflow-hidden bg-[var(--term-bg)] px-3 py-2.5"
        />
      ) : (
        <div className="min-h-0 flex-1 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-[var(--term-muted)]">
          浏览器预览模式不支持启动真实终端，请在 Electron 桌面端使用。
        </div>
      )}
    </div>
  )
}
