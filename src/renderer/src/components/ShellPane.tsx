import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildTestHopFromHost,
  getAllowedHostAccounts,
  getDefaultHostAddress,
  getHostAddresses,
  getHostJumpChains
} from '@shared/host-utils'
import type { HostAddress, HostRecord } from '@shared/types'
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
import { ActivityRingIcon, HostNodeIcon, PlusIcon, TerminalPromptIcon } from './Icons'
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
  onSelectHost?: (hostId: string) => void
  onOpenHostPicker?: () => void
}

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 30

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
  onSelectHost,
  onOpenHostPicker
}: ShellPaneProps) {
  const cachedSnapshot = useMemo(() => getShellPaneSnapshot(paneKey), [paneKey])
  const [selectedHostId, setSelectedHostId] = useState<string>(
    cachedSnapshot?.selectedHostId ?? activeHostId ?? ''
  )
  const activeHost =
    mode === 'remote'
      ? (hosts.find((h) => h.id === (selectedHostId || activeHostId)) ?? hosts[0] ?? null)
      : null

  const availableAccounts = useMemo(
    () => (activeHost ? getAllowedHostAccounts(activeHost, hostAccountScope) : []),
    [activeHost, hostAccountScope]
  )

  const routeOptions = useMemo<ShellRouteOption[]>(() => {
    if (!activeHost) return []
    const hostMap = new Map((allHosts.length > 0 ? allHosts : hosts).map((h) => [h.id, h.alias]))
    const addrs = getHostAddresses(activeHost)
    const defaultAddr = getDefaultHostAddress(activeHost)
    const orderedAddrs = [defaultAddr, ...addrs.filter((a) => a.id !== defaultAddr.id)]
    const addrMap = new Map(addrs.map((a) => [a.id, a]))
    const list: ShellRouteOption[] = orderedAddrs.map((addr) => ({
      id: `direct:${addr.id}`,
      label: `直连 · ${addr.label || addr.hostname}`,
      detail: `${addr.hostname}:${addr.port}`,
      sublabel: `${addr.id === defaultAddr.id ? '默认 · ' : ''}${addr.hostname}:${addr.port}`,
      address: addr,
      hopHostIds: [],
      hostname: addr.hostname,
      port: addr.port
    }))
    for (const chain of getHostJumpChains(activeHost)) {
      const targetAddr = addrMap.get(chain.addressId) ?? defaultAddr
      const hops = chain.hopHostIds.map((id) => hostMap.get(id) ?? id).join(' → ')
      const routeDetail = `${hops ? `${hops} → ` : ''}${targetAddr.hostname}:${targetAddr.port}`
      list.push({
        id: `jump:${chain.id}`,
        label: `${chain.name} (${hops || '直连'} → ${targetAddr.label || targetAddr.hostname})`,
        detail: routeDetail,
        sublabel: routeDetail,
        address: targetAddr,
        hopHostIds: chain.hopHostIds,
        hostname: targetAddr.hostname,
        port: targetAddr.port
      })
    }
    return list
  }, [activeHost, allHosts, hosts])

  const defaultRouteId = useMemo(
    () => (activeHost ? `direct:${getDefaultHostAddress(activeHost).id}` : ''),
    [activeHost]
  )

  const hostSelectOptions = useMemo<SelectOption[]>(
    () => hosts.map((h) => ({ value: h.id, label: h.alias, sublabel: h.hostname })),
    [hosts]
  )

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
  const [testingConn, setTestingConn] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(
    cachedSnapshot?.sessionId ?? null
  )
  const [sessionStatus, setSessionStatus] = useState<ShellPaneStatus>(
    cachedSnapshot?.status ?? 'idle'
  )
  const [sessionError, setSessionError] = useState<string | null>(
    cachedSnapshot?.error ?? null
  )
  const [reconnectNonce, setReconnectNonce] = useState(0)
  const [hasSelection, setHasSelection] = useState(false)
  const [copiedSelection, setCopiedSelection] = useState(false)

  const bridge = useMemo(() => getBridge(), [])
  const isElectronRuntime = bridge.getPlatform() !== 'web'
  const terminalWrapperRef = useRef<HTMLDivElement>(null)
  const cachedTerminalRef = useRef<CachedShellTerminal | null>(null)
  const sessionIdRef = useRef<string | null>(cachedSnapshot?.sessionId ?? null)
  const mountedRef = useRef(true)
  const connectGenerationRef = useRef(0)
  const lastTargetKeyRef = useRef<string | null>(cachedSnapshot?.targetKey ?? null)
  const lastReconnectNonceRef = useRef(0)
  const lastPushedSizeRef = useRef('')
  const copiedTimerRef = useRef<number | null>(null)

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
      const fallback = routeOptions.some((r) => r.id === defaultRouteId)
        ? defaultRouteId
        : routeOptions[0]!.id
      setSelectedRouteId(fallback)
    }
  }, [routeOptions, selectedRouteId, defaultRouteId])

  useEffect(() => {
    if (localDirs.length > 0 && !localDirs.includes(selectedDir)) {
      setSelectedDir(localDirs[0]!)
    } else if (localDirs.length === 0 && selectedDir !== '~') {
      setSelectedDir('~')
    }
  }, [localDirs, selectedDir])

  const activeAccount =
    availableAccounts.find((a) => a.id === selectedAccountId) ?? availableAccounts[0] ?? null
  const activeRoute =
    routeOptions.find((r) => r.id === selectedRouteId) ?? routeOptions[0] ?? null

  const targetKey =
    mode === 'remote'
      ? `remote:${activeHost?.id ?? 'none'}:${activeAccount?.id ?? 'def'}:${activeRoute?.id ?? 'def'}`
      : `local:${selectedDir}`

  useEffect(() => {
    mountedRef.current = true
    markShellPaneActive(paneKey)
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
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
      setCopiedSelection(true)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null
        setCopiedSelection(false)
      }, 1200)
    } catch {
      // Clipboard permissions may be unavailable in some environments.
    }
  }

  const copyTerminalSelection = async () => {
    const term = cachedTerminalRef.current?.term
    if (!term) return
    await copyTerminalText(term.getSelection())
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
      const currentSessionId = sessionIdRef.current
      if (!currentSessionId) return
      void bridge
        .writeShellSession({ sessionId: currentSessionId, data })
        .catch(() => {})
    })
    const resizeDisposable = entry.term.onResize(() => pushSize())
    const selectionDisposable = entry.term.onSelectionChange(() => {
      setHasSelection(entry.term.hasSelection())
    })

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

    setHasSelection(entry.term.hasSelection())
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
      selectionDisposable.dispose()
      if (entry.host.parentElement === wrapper) {
        wrapper.removeChild(entry.host)
      }
      if (cachedTerminalRef.current === entry) {
        cachedTerminalRef.current = null
      }
    }
  }, [bridge, isElectronRuntime, paneKey])

  useEffect(() => {
    const targetChanged =
      lastTargetKeyRef.current !== null && lastTargetKeyRef.current !== targetKey
    const reconnectRequested = lastReconnectNonceRef.current !== reconnectNonce
    lastTargetKeyRef.current = targetKey
    lastReconnectNonceRef.current = reconnectNonce

    const previousId = sessionIdRef.current
    if ((targetChanged || reconnectRequested) && previousId) {
      sessionIdRef.current = null
      setSessionId(null)
      updateShellPaneSnapshot(paneKey, { sessionId: null })
      void bridge.closeShellSession(previousId).catch(() => {})
    }

    if (targetChanged || reconnectRequested) {
      const term = cachedTerminalRef.current?.term
      if (term) term.reset()
      lastPushedSizeRef.current = ''
    }

    if (mode === 'remote' && (!activeHost || !activeAccount || !activeRoute)) {
      setSessionStatus('idle')
      return
    }
    if (!isElectronRuntime) {
      setSessionStatus('idle')
      return
    }

    if (!targetChanged && !reconnectRequested && sessionIdRef.current) {
      setSessionStatus('connected')
      return
    }

    let cancelled = false
    const generation = ++connectGenerationRef.current
    setSessionError(null)
    setSessionStatus('connecting')
    setSessionId(null)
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
  }, [bridge, isElectronRuntime, mode, reconnectNonce, targetKey])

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
      <div className="flex h-full flex-col items-center justify-center bg-[var(--term-bg)] p-6 text-center">
        <p className="text-[13.5px] text-[var(--term-muted)]">暂无主机</p>
        {onOpenHostPicker && (
          <button
            type="button"
            onClick={onOpenHostPicker}
            className="mt-2.5 inline-flex h-7 items-center gap-1 rounded-md bg-[var(--btn-solid-bg)] px-2.5 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
          >
            <PlusIcon size={12} />
            <span>选择主机</span>
          </button>
        )}
      </div>
    )
  }

  const effectiveUsername = activeAccount?.username ?? activeHost?.username ?? 'ops'

  const handleTestActiveRoute = async () => {
    if (mode !== 'remote' || !activeHost || !activeAccount || !activeRoute || testingConn) return
    setTestingConn(true)
    const hostById = new Map((allHosts.length > 0 ? allHosts : hosts).map((h) => [h.id, h]))
    const hops = activeRoute.hopHostIds
      .map((id) => hostById.get(id))
      .filter((h): h is HostRecord => Boolean(h))
      .map((h) => buildTestHopFromHost(h))

    try {
      const res = await getBridge().testHostConnection({
        target: buildTestHopFromHost(activeHost, {
          address: activeRoute.address,
          account: activeAccount
        }),
        hops
      })
      const trace = res.steps
        .map((s) =>
          s.ok ? `${s.alias} ${s.latencyMs}ms` : `${s.alias} 失败(${s.error ?? '错误'})`
        )
        .join(' → ')
      writeTerminalNotice(
        res.ok ? `✓ 连接测试通过 (${res.totalMs}ms): ${trace}` : `✕ 连接测试失败: ${trace}`,
        res.ok ? '32' : '31'
      )
    } finally {
      setTestingConn(false)
    }
  }

  const handleClear = () => {
    const term = cachedTerminalRef.current?.term
    if (!term) return
    term.clear()
    term.focus()
  }

  return (
    <div
      data-shell-surface="true"
      className="relative flex h-full min-h-0 flex-col bg-[var(--term-bg)] text-[var(--term-ink)]"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--term-border)] bg-[var(--term-header-bg)] px-2.5 py-1.5 text-[12.5px]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {mode === 'remote' && activeHost ? (
            <>
              {hosts.length > 1 && onSelectHost ? (
                <span className="inline-flex items-center gap-1">
                  <HostNodeIcon size={12} className="shrink-0 text-[var(--term-muted)]" />
                  <Select
                    ariaLabel="主机"
                    value={activeHost.id}
                    options={hostSelectOptions}
                    onChange={(hostId) => {
                      setSelectedHostId(hostId)
                      onSelectHost(hostId)
                    }}
                    size="xs"
                    variant="terminal"
                    mono
                    className="max-w-[132px]"
                    minMenuWidth={200}
                  />
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-mono font-medium text-[var(--term-ink)]">
                  <HostNodeIcon size={12} className="shrink-0 text-[var(--term-muted)]" />
                  <span>{activeHost.alias}</span>
                </span>
              )}

              {availableAccounts.length > 1 ? (
                <Select
                  ariaLabel="登录账号"
                  value={activeAccount?.id ?? ''}
                  options={accountSelectOptions}
                  onChange={setSelectedAccountId}
                  size="xs"
                  variant="terminal"
                  mono
                  className="max-w-[104px]"
                  minMenuWidth={150}
                />
              ) : (
                <span className="font-mono text-[12px] text-[var(--term-muted)]">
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
                  className="min-w-0 max-w-[190px] flex-1"
                  minMenuWidth={260}
                />
              ) : (
                activeRoute && (
                  <span className="truncate font-mono text-[12px] text-[var(--term-muted)]">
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

        <div className="flex shrink-0 items-center gap-1">
          {mode === 'remote' && activeHost && (
            <button
              type="button"
              disabled={testingConn}
              onClick={() => void handleTestActiveRoute()}
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)] disabled:opacity-60"
            >
              {testingConn && <ActivityRingIcon size={10} />}
              <span>{testingConn ? '测试中' : '测试'}</span>
            </button>
          )}
          <span
            title={sessionError ?? undefined}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[11.5px] text-[var(--term-muted)]"
          >
            {sessionStatus === 'connecting' && <ActivityRingIcon size={10} />}
            {sessionStatus === 'connected' && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok-dot)]" />
            )}
            {sessionStatus === 'closed' && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--term-muted)]" />
            )}
            {sessionStatus === 'error' && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-err-dot)]" />
            )}
            <span>
              {!isElectronRuntime
                ? '仅桌面端'
                : sessionStatus === 'connecting'
                  ? '连接中'
                  : sessionStatus === 'connected'
                    ? '已连接'
                    : sessionStatus === 'closed'
                      ? '已断开'
                      : sessionStatus === 'error'
                        ? '连接失败'
                        : '未连接'}
            </span>
          </span>
          <button
            type="button"
            disabled={!hasSelection}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void copyTerminalSelection()}
            title="复制选中文本"
            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)] disabled:opacity-40"
          >
            {copiedSelection ? '已复制' : '复制'}
          </button>
          <button
            type="button"
            onClick={() => void pasteIntoTerminal()}
            title="粘贴到终端"
            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)]"
          >
            粘贴
          </button>
          {isElectronRuntime && sessionStatus !== 'connecting' && (
            <button
              type="button"
              onClick={() => setReconnectNonce((value) => value + 1)}
              className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)]"
            >
              重连
            </button>
          )}
          <button
            type="button"
            onClick={handleClear}
            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)]"
          >
            清屏
          </button>
        </div>
      </div>

      {sessionError && (
        <div className="flex shrink-0 items-start gap-2 border-b border-[var(--term-border)] bg-[var(--status-err-bg)] px-3 py-1.5 text-[12px] text-[var(--status-err-ink)]">
          <span className="min-w-0 flex-1 break-words">{sessionError}</span>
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
