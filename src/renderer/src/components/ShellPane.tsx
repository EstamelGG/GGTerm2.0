import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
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
  type ShellPaneStatus,
  type ShellTerminalLine
} from '../state/shell-sessions'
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
    const orderedAddrs = [
      defaultAddr,
      ...addrs.filter((a) => a.id !== defaultAddr.id)
    ]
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
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>(cachedSnapshot?.history ?? [])
  const [historyCursor, setHistoryCursor] = useState<number>(-1)
  const [linesByTarget, setLinesByTarget] = useState<
    Record<string, ShellTerminalLine[]>
  >(cachedSnapshot?.linesByTarget ?? {})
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
  const scrollEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const outputLineByTargetRef = useRef<Record<string, string>>({
    ...(cachedSnapshot?.outputLineByTarget ?? {})
  })
  const lineSeqRef = useRef(0)
  const sessionIdRef = useRef<string | null>(cachedSnapshot?.sessionId ?? null)
  const mountedRef = useRef(true)
  const connectGenerationRef = useRef(0)
  const lastTargetKeyRef = useRef<string | null>(cachedSnapshot?.targetKey ?? null)
  const lastReconnectNonceRef = useRef(0)
  const terminalSizeRef = useRef<{ cols: number; rows: number }>({ cols: 120, rows: 30 })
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

  const lines = linesByTarget[targetKey] ?? []
  const lastLine = lines[lines.length - 1]

  const appendLine = (key: string, kind: ShellTerminalLine['kind'], text: string) => {
    const id = `${kind}-${Date.now()}-${lineSeqRef.current}`
    lineSeqRef.current += 1
    setLinesByTarget((prev) => ({
      ...prev,
      [key]: [...(prev[key] ?? []), { id, kind, text }]
    }))
    return id
  }

  const appendOutput = (key: string, chunk: string) => {
    if (!chunk) return
    setLinesByTarget((prev) => {
      const list = prev[key] ?? []
      const existingId = outputLineByTargetRef.current[key]
      if (existingId) {
        const index = list.findIndex((line) => line.id === existingId)
        if (index >= 0) {
          const next = list.slice()
          next[index] = { ...next[index]!, text: next[index]!.text + chunk }
          return { ...prev, [key]: next }
        }
      }
      const id = `output-${Date.now()}-${lineSeqRef.current}`
      lineSeqRef.current += 1
      outputLineByTargetRef.current[key] = id
      return { ...prev, [key]: [...list, { id, kind: 'output', text: chunk }] }
    })
  }

  const clearTerminal = () => {
    outputLineByTargetRef.current[targetKey] = ''
    setLinesByTarget((prev) => ({ ...prev, [targetKey]: [] }))
  }

  const measureTerminalSize = (): { cols: number; rows: number } => {
    const viewport = viewportRef.current
    if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
      return terminalSizeRef.current
    }
    const probeWidth = measureRef.current?.getBoundingClientRect().width ?? 0
    const charWidth = probeWidth > 0 ? probeWidth / 10 : 7.8
    const style = window.getComputedStyle(viewport)
    const paddingX =
      (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    const paddingY =
      (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
    const lineHeight = parseFloat(style.lineHeight) || 20
    const cols = Math.max(
      20,
      Math.min(
        240,
        Math.floor((viewport.clientWidth - paddingX) / Math.max(4, charWidth))
      )
    )
    const rows = Math.max(
      5,
      Math.min(
        80,
        Math.floor((viewport.clientHeight - paddingY) / Math.max(10, lineHeight))
      )
    )
    terminalSizeRef.current = { cols, rows }
    return terminalSizeRef.current
  }

  const getTerminalSelectionText = (): string => {
    const selection = window.getSelection()
    const text = selection?.toString() ?? ''
    if (!text.trim() || !selection) return ''
    const viewport = viewportRef.current
    if (!viewport) return ''
    const anchorInside = selection.anchorNode ? viewport.contains(selection.anchorNode) : false
    const focusInside = selection.focusNode ? viewport.contains(selection.focusNode) : false
    return anchorInside || focusInside ? text : ''
  }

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
      linesByTarget,
      outputLineByTarget: { ...outputLineByTargetRef.current },
      selectedHostId,
      selectedAccountId,
      selectedRouteId,
      selectedDir,
      history
    })
  }, [
    paneKey,
    targetKey,
    sessionId,
    sessionStatus,
    sessionError,
    linesByTarget,
    selectedHostId,
    selectedAccountId,
    selectedRouteId,
    selectedDir,
    history
  ])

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
    const size = measureTerminalSize()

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
          appendLine(targetKey, 'system', `无法连接终端：${message}`)
          return
        }

        sessionIdRef.current = result.sessionId
        lastPushedSizeRef.current = ''
        setSessionId(result.sessionId)
        setSessionStatus('connected')
      } catch (error) {
        if (cancelled || generation !== connectGenerationRef.current) return
        const message = error instanceof Error ? error.message : '无法启动终端会话'
        setSessionStatus('error')
        setSessionError(message)
        appendLine(targetKey, 'system', `无法连接终端：${message}`)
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

    const poll = async () => {
      if (cancelled) return
      try {
        const result = await bridge.readShellSession({
          sessionId,
          waitMs: 0,
          maxChars: 60_000
        })
        if (cancelled || sessionIdRef.current !== sessionId) return
        if (!result.ok) {
          const message = result.error ?? '读取终端输出失败'
          sessionIdRef.current = null
          setSessionId(null)
          setSessionStatus('error')
          setSessionError(message)
          appendLine(targetKey, 'system', `终端连接已断开：${message}`)
          return
        }
        if (result.output) appendOutput(targetKey, result.output)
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
      if (!cancelled) {
        timer = window.setTimeout(() => void poll(), 140)
      }
    }

    timer = window.setTimeout(() => void poll(), 80)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [bridge, sessionId, targetKey])

  useEffect(() => {
    lastPushedSizeRef.current = ''
    const viewport = viewportRef.current
    if (!viewport || !sessionId) return

    let frame = 0
    const pushSize = () => {
      const size = measureTerminalSize()
      if (sessionIdRef.current !== sessionId) return
      const signature = `${sessionId}:${size.cols}x${size.rows}`
      if (lastPushedSizeRef.current === signature) return
      lastPushedSizeRef.current = signature
      void bridge
        .resizeShellSession({ sessionId, cols: size.cols, rows: size.rows })
        .catch(() => {})
    }
    const schedulePush = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(pushSize)
    }

    schedulePush()
    const observer = new ResizeObserver(schedulePush)
    observer.observe(viewport)
    window.addEventListener('resize', schedulePush)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', schedulePush)
    }
  }, [bridge, sessionId])

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ block: 'end' })
  }, [lastLine?.id, lastLine?.text.length, targetKey])

  useEffect(() => {
    const updateSelection = () => setHasSelection(Boolean(getTerminalSelectionText()))
    document.addEventListener('selectionchange', updateSelection)
    return () => document.removeEventListener('selectionchange', updateSelection)
  }, [])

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
  const promptPrefix =
    mode === 'remote' && activeHost
      ? `${effectiveUsername}@${activeHost.alias}:~$`
      : `${selectedDir} $`

  const handleInterrupt = async () => {
    if (!sessionId || sessionStatus !== 'connected') return
    try {
      const result = await bridge.interruptShellSession({
        sessionId,
        waitMs: 300,
        maxChars: 60_000
      })
      if (!result.ok) {
        appendLine(targetKey, 'system', `无法中断当前命令：${result.error ?? '未知错误'}`)
        return
      }
      if (result.output) appendOutput(targetKey, result.output)
      if (result.closed) {
        sessionIdRef.current = null
        setSessionId(null)
        setSessionStatus('closed')
      }
    } catch (error) {
      appendLine(
        targetKey,
        'system',
        `无法中断当前命令：${error instanceof Error ? error.message : '系统调用失败'}`
      )
    }
  }

  const handleCopySelection = async () => {
    const text = getTerminalSelectionText()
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
      // Clipboard permissions may be unavailable in preview environments.
    }
  }

  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return
      const singleLine = text.replace(/\r\n?/g, '\n').replace(/\n/g, ' ')
      setInput((prev) => `${prev}${singleLine}`)
      requestAnimationFrame(() => {
        const inputEl = inputRef.current
        if (!inputEl) return
        inputEl.focus()
        inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length)
      })
    } catch {
      // Clipboard permissions may be unavailable in preview environments.
    }
  }

  const handleTerminalKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    const key = event.key.toLowerCase()
    const target = event.target as HTMLElement | null
    const editable = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA'

    if (key === 'c') {
      if (!getTerminalSelectionText()) return
      event.preventDefault()
      void handleCopySelection()
      return
    }
    if (key === 'v' && !editable) {
      event.preventDefault()
      void handlePasteFromClipboard()
    }
  }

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
      appendLine(
        targetKey,
        'system',
        res.ok ? `✓ 连接测试通过 (${res.totalMs}ms): ${trace}` : `✕ 连接测试失败: ${trace}`
      )
    } finally {
      setTestingConn(false)
    }
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const cmd = input.trim()
    if (!cmd) return
    setInput('')
    setHistory((prev) => [cmd, ...prev].slice(0, 50))
    setHistoryCursor(-1)

    if (cmd === 'clear') {
      clearTerminal()
      return
    }

    if (!isElectronRuntime) {
      appendLine(targetKey, 'system', '浏览器预览模式不支持启动真实终端，请在 Electron 桌面端使用。')
      return
    }
    if (!sessionId || sessionStatus !== 'connected') {
      appendLine(
        targetKey,
        'system',
        sessionStatus === 'connecting'
          ? '终端正在连接，请稍候。'
          : '终端尚未连接，请点击右上角「重连」。'
      )
      return
    }

    outputLineByTargetRef.current[targetKey] = ''
    appendLine(targetKey, 'input', `${promptPrefix} ${cmd}`)
    const currentSessionId = sessionId
    void bridge
      .writeShellSession({
        sessionId: currentSessionId,
        data: `${cmd}\n`,
        waitMs: 0,
        maxChars: 60_000
      })
      .then((result) => {
        if (!result.ok) {
          appendLine(targetKey, 'system', `命令发送失败：${result.error ?? '未知错误'}`)
          return
        }
        if (result.output) appendOutput(targetKey, result.output)
        if (result.closed && sessionIdRef.current === currentSessionId) {
          sessionIdRef.current = null
          setSessionId(null)
          setSessionStatus('closed')
        }
      })
      .catch((error) => {
        appendLine(
          targetKey,
          'system',
          `命令发送失败：${error instanceof Error ? error.message : '系统调用失败'}`
        )
      })
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (
      e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      e.key.toLowerCase() === 'c' &&
      e.currentTarget.selectionStart === e.currentTarget.selectionEnd &&
      !getTerminalSelectionText()
    ) {
      e.preventDefault()
      setInput('')
      void handleInterrupt()
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (history.length === 0) return
      const next = Math.min(history.length - 1, historyCursor + 1)
      setHistoryCursor(next)
      setInput(history[next] ?? '')
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (historyCursor <= 0) {
        setHistoryCursor(-1)
        setInput('')
      } else {
        const next = historyCursor - 1
        setHistoryCursor(next)
        setInput(history[next] ?? '')
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault()
      clearTerminal()
    }
  }

  return (
    <div
      data-shell-surface="true"
      onKeyDown={handleTerminalKeyDown}
      className="relative flex h-full flex-col bg-[var(--term-bg)] text-[var(--term-ink)]"
    >
      <span
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute -left-[9999px] top-0 whitespace-pre font-mono text-[13px]"
      >
        MMMMMMMMMM
      </span>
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
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCopySelection()}
            title="复制选中文本"
            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-[var(--term-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--term-ink)] disabled:opacity-40"
          >
            {copiedSelection ? '已复制' : '复制'}
          </button>
          <button
            type="button"
            onClick={() => void handlePasteFromClipboard()}
            title="粘贴到命令输入"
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
            onClick={clearTerminal}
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

      <div
        ref={viewportRef}
        tabIndex={0}
        className="flex-1 cursor-text select-text overflow-y-auto px-3 py-2.5 font-mono text-[13px] leading-relaxed focus:outline-none"
        onClick={() => {
          if (!getTerminalSelectionText()) inputRef.current?.focus()
        }}
      >
        <div className="space-y-1.5">
          {lines.length === 0 && !isElectronRuntime && (
            <pre className="whitespace-pre-wrap break-all font-mono text-[var(--term-muted)]">
              浏览器预览模式不支持启动真实终端，请在 Electron 桌面端使用。
            </pre>
          )}
          {lines.length === 0 &&
            isElectronRuntime &&
            (sessionStatus === 'connecting' || sessionStatus === 'idle') && (
              <pre className="whitespace-pre-wrap break-all font-mono text-[var(--term-muted)]">
                {sessionStatus === 'connecting' ? '正在启动交互式终端会话…' : '正在准备终端…'}
              </pre>
            )}
          {lines.map((line) => (
            <pre
              key={line.id}
              className={`select-text whitespace-pre-wrap break-all font-mono ${
                line.kind === 'system'
                  ? 'text-[var(--term-muted)]'
                  : line.kind === 'input'
                    ? 'font-medium text-[var(--term-cmd)]'
                    : 'text-[var(--term-ink)]'
              }`}
            >
              {line.text}
            </pre>
          ))}
        </div>
        <div ref={scrollEndRef} />
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-1.5 border-t border-[var(--term-border)] bg-[var(--term-input-bg)] px-3 py-2 font-mono text-[13px]"
      >
        <span className="max-w-[46%] shrink-0 truncate font-medium text-[var(--term-prompt)]">
          {promptPrefix}
        </span>
        <label htmlFor={`shell-input-${mode}`} className="sr-only">
          输入终端命令
        </label>
        <input
          id={`shell-input-${mode}`}
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          autoComplete="off"
          spellCheck={false}
          placeholder={
            !isElectronRuntime
              ? '请在 Electron 桌面端使用终端'
              : sessionStatus === 'connecting'
                ? '正在连接...'
                : sessionStatus === 'connected'
                  ? '输入命令...'
                  : '终端未连接，可点击重连'
          }
          className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-[var(--term-ink)] placeholder:text-[var(--term-muted)] focus:outline-none"
        />
      </form>
    </div>
  )
}
