import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent
} from 'react'
import {
  buildTestHopsFromIds,
  getDefaultHostJumpChain,
  getHostAccounts,
  getHostAddresses,
  getHostJumpChains,
  getHostNotesValidationError,
  HOST_NOTES_MAX_LENGTH,
  normalizeHostNotes
} from '@shared/host-utils'
import type {
  CreateHostInput,
  TestConnectionHopInput,
  TestConnectionStepResult,
  TestHostConnectionResult
} from '@shared/ipc'
import type {
  HostAccount,
  HostAddress,
  HostFolder,
  HostRecord,
  JumpChain
} from '@shared/types'
import { getBridge } from '../state/bridge'
import {
  ActivityRingIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  HostNodeIcon,
  PaperclipIcon,
  PlusIcon,
  TrashIcon
} from './Icons'
import { Select, type SelectOption } from './Select'
import { StatusIcon } from './StatusIcon'
import { useDismissable } from '../hooks/useDismissable'

interface HostEditorModalProps {
  open: boolean
  host: HostRecord | null
  allHosts: HostRecord[]
  folders: HostFolder[]
  defaultFolderId?: string | null
  onClose: () => void
  onSave: (hostId: string | null, input: CreateHostInput) => Promise<void>
}

interface InlineTestState {
  status: 'testing' | 'ok' | 'fail'
  label: string
  result?: TestHostConnectionResult
}

function makeId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`
}

function normalizePrivateKeyText(raw: string): string {
  let value = raw.replace(/\r\n?/g, '\n').trim()
  if (!value.includes('\n') && value.includes('\\n')) {
    value = value.replace(/\\n/g, '\n')
  }
  return value
}

function looksLikePrivateKey(value: string): boolean {
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value)
}

function summarizePrivateKey(value?: string): string {
  const normalized = normalizePrivateKeyText(value ?? '')
  if (!normalized) return ''
  const type = normalized.match(/-----BEGIN ([A-Z0-9 ]+?)-----/)?.[1] ?? '私钥'
  return `${type} · ${normalized.split('\n').length} 行`
}

function StepOutcome({ step }: { step?: TestConnectionStepResult }) {
  if (!step) return null
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap font-mono text-[12px] tabular-nums ${
        step.ok ? 'text-[var(--status-ok-ink)]' : 'text-[var(--status-err-ink)]'
      }`}
    >
      {step.ok ? (
        <>
          <StatusIcon status="success" size={12} />
          <span>{step.latencyMs}ms</span>
        </>
      ) : (
        <>
          <StatusIcon status="error" size={12} />
          <span>{step.error ?? '失败'}</span>
        </>
      )}
    </span>
  )
}

export function HostEditorModal({
  open,
  host,
  allHosts,
  folders,
  defaultFolderId = null,
  onClose,
  onSave
}: HostEditorModalProps) {
  const [view, setView] = useState<'basic' | 'jump-chains'>('basic')
  const [alias, setAlias] = useState('')
  const [folderId, setFolderId] = useState('')
  const [notes, setNotes] = useState('')
  const [addresses, setAddresses] = useState<HostAddress[]>([])
  const [accounts, setAccounts] = useState<HostAccount[]>([])
  const [jumpChains, setJumpChains] = useState<JumpChain[]>([])
  const [invalidKeys, setInvalidKeys] = useState<Set<string>>(() => new Set())
  const [shakingKeys, setShakingKeys] = useState<Set<string>>(() => new Set())
  const [accountTestRouteId, setAccountTestRouteId] = useState('')
  const [jumpTestAccountId, setJumpTestAccountId] = useState('')
  const [addrTests, setAddrTests] = useState<Record<string, InlineTestState>>({})
  const [accTests, setAccTests] = useState<Record<string, InlineTestState>>({})
  const [chainTests, setChainTests] = useState<Record<string, InlineTestState>>({})
  const [keyEditingIds, setKeyEditingIds] = useState<Set<string>>(() => new Set())
  const [keyErrors, setKeyErrors] = useState<Record<string, string>>({})
  const [keyImportAccountId, setKeyImportAccountId] = useState<string | null>(null)
  const [draggingKeyAccountId, setDraggingKeyAccountId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const keyFileInputRef = useRef<HTMLInputElement>(null)
  const shakeTimerRef = useRef<number | null>(null)

  const clearInvalid = (key: string) => {
    setInvalidKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }

  const triggerInvalid = (keys: string[]) => {
    const nextSet = new Set(keys)
    setInvalidKeys(nextSet)
    setShakingKeys(new Set())
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current)
    }
    requestAnimationFrame(() => {
      setShakingKeys(nextSet)
      shakeTimerRef.current = window.setTimeout(() => {
        setShakingKeys(new Set())
        shakeTimerRef.current = null
      }, 360)
    })
    const firstKey = keys[0]
    if (firstKey) {
      const target = formRef.current?.querySelector<HTMLElement>(
        `[data-field-key="${CSS.escape(firstKey)}"]`
      )
      target?.focus()
    }
  }

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setView('basic')
    setInvalidKeys(new Set())
    setShakingKeys(new Set())
    setAddrTests({})
    setAccTests({})
    setChainTests({})
    setKeyErrors({})
    setKeyImportAccountId(null)
    setDraggingKeyAccountId(null)
    if (host) {
      const nextAddrs = getHostAddresses(host).map((a) => ({ ...a }))
      const nextAccs = getHostAccounts(host).map((a) => ({ ...a }))
      const defAddr = nextAddrs.find((a) => a.isDefault) ?? nextAddrs[0]
      const defAcc = nextAccs.find((a) => a.isDefault) ?? nextAccs[0]
      const defaultJumpChain = getDefaultHostJumpChain(host)
      setAlias(host.alias)
      setFolderId(host.folderId ?? '')
      setNotes(host.notes ?? '')
      setAddresses(nextAddrs)
      setAccounts(nextAccs)
      setKeyEditingIds(
        new Set(
          nextAccs
            .filter((acc) => acc.authMethod === 'key' && !acc.privateKey?.trim())
            .map((acc) => acc.id)
        )
      )
      setJumpChains(
        getHostJumpChains(host).map((c) => ({
          ...c,
          hopHostIds: [...c.hopHostIds],
          isDefault: c.id === defaultJumpChain?.id
        }))
      )
      setAccountTestRouteId(
        defaultJumpChain
          ? `jump:${defaultJumpChain.id}`
          : defAddr
            ? `direct:${defAddr.id}`
            : ''
      )
      setJumpTestAccountId(defAcc?.id ?? '')
    } else {
      const initAddrId = makeId('addr')
      const initAccId = makeId('acc')
      setAlias('')
      setFolderId(defaultFolderId ?? '')
      setNotes('')
      setAddresses([
        { id: initAddrId, label: '内网', hostname: '', port: 22, isDefault: true }
      ])
      setAccounts([
        { id: initAccId, username: 'root', authMethod: 'password', password: '', isDefault: true }
      ])
      setKeyEditingIds(new Set())
      setJumpChains([])
      setAccountTestRouteId(`direct:${initAddrId}`)
      setJumpTestAccountId(initAccId)
    }
  }, [open, host, defaultFolderId])

  useDismissable({
    open,
    onDismiss: () => {
      if (view === 'jump-chains') {
        setView('basic')
      } else {
        onClose()
      }
    },
    closeOnOutsideClick: false,
    restoreFocus: true
  })

  const hostById = useMemo(() => new Map(allHosts.map((h) => [h.id, h])), [allHosts])
  const effectiveDefaultJumpChain = useMemo(() => {
    const usableChains = jumpChains.filter((chain) => chain.hopHostIds.length > 0)
    return usableChains.find((chain) => chain.isDefault) ?? usableChains[0]
  }, [jumpChains])

  const folderSelectOptions = useMemo<SelectOption[]>(() => {
    const byParent = new Map<string | null, HostFolder[]>()
    for (const f of folders) {
      const key = f.parentId ?? null
      const list = byParent.get(key) ?? []
      list.push(f)
      byParent.set(key, list)
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    }

    const opts: SelectOption[] = [{ value: '', label: '根目录', indent: 0 }]
    const walk = (parentId: string | null, depth: number, prefix: string[]) => {
      const children = byParent.get(parentId) ?? []
      for (const folder of children) {
        const pathParts = [...prefix, folder.name]
        opts.push({
          value: folder.id,
          label: folder.name,
          triggerLabel: pathParts.join(' / '),
          indent: depth,
          icon: <FolderIcon size={13} />
        })
        walk(folder.id, depth + 1, pathParts)
      }
    }
    walk(null, 0, [])
    return opts
  }, [folders])

  const authMethodOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'password', label: '密码' },
      { value: 'key', label: '私钥' }
    ],
    []
  )

  const addressSelectOptions = useMemo<SelectOption[]>(
    () =>
      addresses.map((addr) => ({
        value: addr.id,
        label: addr.label || addr.hostname || '未命名地址',
        triggerLabel: `${addr.label ? `${addr.label} · ` : ''}${addr.hostname || '未填地址'}:${addr.port}`,
        sublabel: `${addr.hostname || '未填地址'}:${addr.port}${addr.isDefault ? ' · 默认' : ''}`
      })),
    [addresses]
  )

  const accountTestRoutes = useMemo(() => {
    const routes: Array<{
      id: string
      kind: 'direct' | 'jump'
      targetId: string
      address?: HostAddress
    }> = addresses.map((addr) => ({
      id: `direct:${addr.id}`,
      kind: 'direct' as const,
      targetId: addr.id,
      address: addr
    }))
    for (const chain of jumpChains) {
      if (chain.hopHostIds.length === 0) continue
      routes.push({
        id: `jump:${chain.id}`,
        kind: 'jump' as const,
        targetId: chain.id,
        address: addresses.find((a) => a.id === chain.addressId) ?? addresses[0]
      })
    }
    return routes
  }, [addresses, jumpChains])

  const accountTestRouteOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = addresses.map((addr) => ({
      value: `direct:${addr.id}`,
      label: `直连 · ${addr.label || addr.hostname || '未填地址'}`,
      sublabel: `${!effectiveDefaultJumpChain && addr.isDefault ? '默认 · ' : ''}${addr.hostname || '未填'}:${addr.port}`
    }))
    for (const chain of jumpChains) {
      if (chain.hopHostIds.length === 0) continue
      const targetAddr = addresses.find((a) => a.id === chain.addressId) ?? addresses[0]
      const hopNames = chain.hopHostIds.map((id) => hostById.get(id)?.alias ?? id).join(' → ')
      opts.push({
        value: `jump:${chain.id}`,
        label: `跳板 · ${chain.name || '未命名'}`,
        sublabel: `${chain.id === effectiveDefaultJumpChain?.id ? '默认 · ' : ''}${hopNames} → ${targetAddr?.hostname || '未填'}${targetAddr?.port ? `:${targetAddr.port}` : ''}`
      })
    }
    return opts
  }, [addresses, jumpChains, hostById, effectiveDefaultJumpChain])

  const jumpTestAccountOptions = useMemo<SelectOption[]>(
    () =>
      accounts.map((acc) => ({
        value: acc.id,
        label: acc.username || '未填用户名',
        sublabel: `${acc.isDefault ? '默认 · ' : ''}${acc.authMethod === 'password' ? '密码' : '私钥'}`
      })),
    [accounts]
  )

  useEffect(() => {
    if (accountTestRouteOptions.length === 0) return
    if (!accountTestRouteOptions.some((o) => o.value === accountTestRouteId)) {
      const defAddr = addresses.find((a) => a.isDefault) ?? addresses[0]
      setAccountTestRouteId(
        effectiveDefaultJumpChain
          ? `jump:${effectiveDefaultJumpChain.id}`
          : defAddr
            ? `direct:${defAddr.id}`
            : accountTestRouteOptions[0]!.value
      )
    }
  }, [accountTestRouteOptions, accountTestRouteId, addresses, effectiveDefaultJumpChain])

  useEffect(() => {
    if (accounts.length === 0) return
    if (!accounts.some((a) => a.id === jumpTestAccountId)) {
      const defAcc = accounts.find((a) => a.isDefault) ?? accounts[0]
      setJumpTestAccountId(defAcc?.id ?? '')
    }
  }, [accounts, jumpTestAccountId])

  const jumpCandidateHosts = useMemo(() => {
    return allHosts.filter((h) => !host || h.id !== host.id)
  }, [allHosts, host])

  const jumpHostSelectOptions = useMemo<SelectOption[]>(
    () =>
      jumpCandidateHosts.map((h) => ({
        value: h.id,
        label: h.alias,
        sublabel: `${h.hostname}:${h.port}`
      })),
    [jumpCandidateHosts]
  )

  const configuredJumpCount = useMemo(
    () => jumpChains.filter((c) => c.hopHostIds.length > 0).length,
    [jumpChains]
  )

  if (!open) return null

  const clearAccountTest = (accountId: string) => {
    setAccTests((prev) => {
      if (!prev[accountId]) return prev
      const next = { ...prev }
      delete next[accountId]
      return next
    })
  }

  const clearKeyError = (accountId: string) => {
    setKeyErrors((prev) => {
      if (!prev[accountId]) return prev
      const next = { ...prev }
      delete next[accountId]
      return next
    })
  }

  const openKeyEditor = (accountId: string) => {
    setKeyEditingIds((prev) => new Set(prev).add(accountId))
  }

  const updatePrivateKeyDraft = (accountId: string, value: string) => {
    clearAccountTest(accountId)
    clearKeyError(accountId)
    setAccounts((prev) =>
      prev.map((account) =>
        account.id === accountId
          ? {
              ...account,
              privateKey: value,
              ...(value.trim() ? { privateKeyPath: undefined } : {})
            }
          : account
      )
    )
  }

  const applyPrivateKey = (accountId: string, raw: string) => {
    const normalized = normalizePrivateKeyText(raw)
    if (!normalized) {
      setKeyErrors((prev) => ({ ...prev, [accountId]: '私钥内容为空' }))
      return false
    }
    if (!looksLikePrivateKey(normalized)) {
      setKeyErrors((prev) => ({
        ...prev,
        [accountId]: '未识别到 PEM / OpenSSH 私钥格式'
      }))
      return false
    }
    clearAccountTest(accountId)
    clearKeyError(accountId)
    setAccounts((prev) =>
      prev.map((account) =>
        account.id === accountId
          ? { ...account, privateKey: normalized, privateKeyPath: undefined }
          : account
      )
    )
    setKeyEditingIds((prev) => {
      const next = new Set(prev)
      next.delete(accountId)
      return next
    })
    return true
  }

  const importPrivateKeyFile = async (accountId: string, file: File) => {
    if (file.size > 1024 * 1024) {
      setKeyErrors((prev) => ({ ...prev, [accountId]: '密钥文件不能超过 1MB' }))
      return
    }
    try {
      applyPrivateKey(accountId, await file.text())
    } catch {
      setKeyErrors((prev) => ({ ...prev, [accountId]: '密钥文件读取失败' }))
    }
  }

  const pastePrivateKey = async (accountId: string) => {
    try {
      const text = await navigator.clipboard.readText()
      if (!applyPrivateKey(accountId, text)) {
        openKeyEditor(accountId)
      }
    } catch {
      setKeyErrors((prev) => ({
        ...prev,
        [accountId]: '无法读取剪贴板，请在编辑框中直接粘贴私钥'
      }))
      openKeyEditor(accountId)
    }
  }

  const removePrivateKey = (accountId: string) => {
    clearAccountTest(accountId)
    clearKeyError(accountId)
    setAccounts((prev) =>
      prev.map((account) =>
        account.id === accountId ? { ...account, privateKey: undefined } : account
      )
    )
    openKeyEditor(accountId)
  }

  const openPrivateKeyPicker = (accountId: string) => {
    setKeyImportAccountId(accountId)
    keyFileInputRef.current?.click()
  }

  const handleKeyFileInputChange = async (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0]
    const accountId = keyImportAccountId
    event.target.value = ''
    setKeyImportAccountId(null)
    if (file && accountId) {
      await importPrivateKeyFile(accountId, file)
    }
  }

  const buildTargetHop = (addr: HostAddress, acc: HostAccount): TestConnectionHopInput => ({
    hostId: host?.id,
    alias: alias.trim() || host?.alias || addr.label || addr.hostname || '目标主机',
    hostname: addr.hostname.trim(),
    port: Number(addr.port),
    username: acc.username.trim(),
    authMethod: acc.authMethod,
    password: acc.password,
    privateKeyPath: acc.privateKeyPath,
    privateKey: acc.privateKey
  })

  const runTestAddress = async (addr: HostAddress) => {
    const badKeys: string[] = []
    if (!addr.hostname.trim()) badKeys.push(`addr-host-${addr.id}`)
    const port = Number(addr.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) badKeys.push(`addr-port-${addr.id}`)
    const defAcc = accounts.find((a) => a.isDefault) ?? accounts[0]
    if (!defAcc || !defAcc.username.trim()) {
      if (defAcc) badKeys.push(`acc-user-${defAcc.id}`)
    }
    if (badKeys.length > 0) {
      triggerInvalid(badKeys)
      return
    }

    setAddrTests((prev) => ({ ...prev, [addr.id]: { status: 'testing', label: '测试中' } }))
    const res = await getBridge().testHostConnection({
      target: buildTargetHop(addr, defAcc!)
    })
    const lastStep = res.steps[res.steps.length - 1]
    setAddrTests((prev) => ({
      ...prev,
      [addr.id]: {
        status: res.ok ? 'ok' : 'fail',
        label: res.ok ? `${res.totalMs}ms` : (lastStep?.error ?? '失败'),
        result: res
      }
    }))
  }

  const runTestAccount = async (acc: HostAccount) => {
    const badKeys: string[] = []
    if (!acc.username.trim()) badKeys.push(`acc-user-${acc.id}`)

    let targetAddr = addresses.find((a) => a.isDefault) ?? addresses[0]
    let hops: TestConnectionHopInput[] = []

    const selectedRoute = accountTestRoutes.find((route) => route.id === accountTestRouteId)
    if (selectedRoute?.kind === 'direct') {
      targetAddr = selectedRoute.address ?? targetAddr
    } else if (selectedRoute?.kind === 'jump') {
      const chain = jumpChains.find((c) => c.id === selectedRoute.targetId)
      if (chain) {
        targetAddr = addresses.find((a) => a.id === chain.addressId) ?? targetAddr
        hops = buildTestHopsFromIds(chain.hopHostIds, hostById)
      }
    }

    if (targetAddr) {
      if (!targetAddr.hostname.trim()) badKeys.push(`addr-host-${targetAddr.id}`)
      const port = Number(targetAddr.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        badKeys.push(`addr-port-${targetAddr.id}`)
      }
    }
    if (badKeys.length > 0 || !targetAddr) {
      triggerInvalid(badKeys)
      return
    }

    setAccTests((prev) => ({ ...prev, [acc.id]: { status: 'testing', label: '测试中' } }))
    const res = await getBridge().testHostConnection({
      target: buildTargetHop(targetAddr, acc),
      hops
    })
    const failedStep = res.steps.find((s) => !s.ok)
    setAccTests((prev) => ({
      ...prev,
      [acc.id]: {
        status: res.ok ? 'ok' : 'fail',
        label: res.ok ? `${res.totalMs}ms` : (failedStep?.error ?? '失败'),
        result: res
      }
    }))
  }

  const runTestJumpChain = async (chain: JumpChain) => {
    if (chain.hopHostIds.length === 0) {
      triggerInvalid([`jump-hops-${chain.id}`])
      return
    }
    const targetAddr = addresses.find((a) => a.id === chain.addressId) ?? addresses[0]
    const testAcc =
      accounts.find((a) => a.id === jumpTestAccountId) ??
      accounts.find((a) => a.isDefault) ??
      accounts[0]
    if (!targetAddr || !testAcc) return

    setChainTests((prev) => ({ ...prev, [chain.id]: { status: 'testing', label: '测试中' } }))
    const res = await getBridge().testHostConnection({
      target: buildTargetHop(targetAddr, testAcc),
      hops: buildTestHopsFromIds(chain.hopHostIds, hostById)
    })
    const failedStep = res.steps.find((s) => !s.ok)
    setChainTests((prev) => ({
      ...prev,
      [chain.id]: {
        status: res.ok ? 'ok' : 'fail',
        label: res.ok ? `${res.totalMs}ms` : (failedStep?.error ?? '失败'),
        result: res
      }
    }))
  }

  const clearChainTest = (chainId: string) => {
    setChainTests((prev) => {
      if (!prev[chainId]) return prev
      const next = { ...prev }
      delete next[chainId]
      return next
    })
  }

  const setDefaultAddress = (addrId: string) => {
    setAddresses((prev) => prev.map((a) => ({ ...a, isDefault: a.id === addrId })))
  }

  const removeAddress = (addrId: string) => {
    setAddresses((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.filter((a) => a.id !== addrId)
      if (!next.some((a) => a.isDefault) && next[0]) {
        next[0] = { ...next[0], isDefault: true }
      }
      const fallbackId = next.find((a) => a.isDefault)?.id ?? next[0]!.id
      setJumpChains((chains) =>
        chains.map((c) => (c.addressId === addrId ? { ...c, addressId: fallbackId } : c))
      )
      return next
    })
  }

  const setDefaultAccount = (accId: string) => {
    setAccounts((prev) => prev.map((a) => ({ ...a, isDefault: a.id === accId })))
  }

  const removeAccount = (accId: string) => {
    setAccounts((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.filter((a) => a.id !== accId)
      if (!next.some((a) => a.isDefault) && next[0]) {
        next[0] = { ...next[0], isDefault: true }
      }
      return next
    })
  }

  const addJumpChain = () => {
    const defAddrId = addresses.find((a) => a.isDefault)?.id ?? addresses[0]?.id ?? ''
    const chainId = makeId('jump')
    setJumpChains((prev) => [
      ...prev,
      {
        id: chainId,
        name: `跳板链 ${prev.length + 1}`,
        addressId: defAddrId,
        hopHostIds: [],
        isDefault: prev.length === 0
      }
    ])
    if (jumpChains.length === 0) {
      setAccountTestRouteId(`jump:${chainId}`)
    }
  }

  const setDefaultJumpChain = (chainId: string) => {
    setJumpChains((prev) =>
      prev.map((chain) => ({
        ...chain,
        isDefault: chain.id === chainId
      }))
    )
  }

  const removeJumpChain = (chainId: string) => {
    clearChainTest(chainId)
    setJumpChains((prev) => {
      const next = prev.filter((chain) => chain.id !== chainId)
      if (next.length > 0 && !next.some((chain) => chain.isDefault)) {
        next[0] = { ...next[0]!, isDefault: true }
      }
      return next
    })
  }

  const moveHop = (chainId: string, hopIdx: number, delta: -1 | 1) => {
    clearChainTest(chainId)
    setJumpChains((prev) =>
      prev.map((chain) => {
        if (chain.id !== chainId) return chain
        const nextIdx = hopIdx + delta
        if (nextIdx < 0 || nextIdx >= chain.hopHostIds.length) return chain
        const nextHops = [...chain.hopHostIds]
        const [moved] = nextHops.splice(hopIdx, 1)
        nextHops.splice(nextIdx, 0, moved!)
        return { ...chain, hopHostIds: nextHops }
      })
    )
  }

  const handleFinishJumpChains = () => {
    const badKeys: string[] = []
    for (const chain of jumpChains) {
      if (!chain.name.trim()) badKeys.push(`jump-name-${chain.id}`)
      if (chain.hopHostIds.length === 0) badKeys.push(`jump-hops-${chain.id}`)
    }
    if (badKeys.length > 0) {
      triggerInvalid(badKeys)
      return
    }
    setInvalidKeys(new Set())
    setView('basic')
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (view === 'jump-chains') {
      handleFinishJumpChains()
      return
    }

    const cleanAddresses = addresses.map((a) => ({
      ...a,
      label: a.label?.trim() || undefined,
      hostname: a.hostname.trim(),
      port: Number(a.port)
    }))
    const cleanAccounts = accounts.map((a) => ({
      ...a,
      label: a.label?.trim() || undefined,
      username: a.username.trim(),
      privateKeyPath:
        a.authMethod === 'key' && !a.privateKey?.trim()
          ? a.privateKeyPath?.trim() || undefined
          : undefined,
      privateKey:
        a.authMethod === 'key' && a.privateKey?.trim()
          ? normalizePrivateKeyText(a.privateKey)
          : undefined,
      password: a.authMethod === 'password' ? a.password : undefined
    }))

    const badKeys: string[] = []
    if (!alias.trim()) {
      badKeys.push('alias')
    }
    const normalizedNotes = normalizeHostNotes(notes)
    if (getHostNotesValidationError(normalizedNotes)) {
      badKeys.push('notes')
    }
    for (const addr of cleanAddresses) {
      if (!addr.hostname) badKeys.push(`addr-host-${addr.id}`)
      if (!Number.isInteger(addr.port) || addr.port < 1 || addr.port > 65535) {
        badKeys.push(`addr-port-${addr.id}`)
      }
    }
    for (const acc of cleanAccounts) {
      if (!acc.username) badKeys.push(`acc-user-${acc.id}`)
    }

    if (badKeys.length > 0) {
      triggerInvalid(badKeys)
      return
    }

    const defaultAddr = cleanAddresses.find((a) => a.isDefault) ?? cleanAddresses[0]!
    const defaultAcc = cleanAccounts.find((a) => a.isDefault) ?? cleanAccounts[0]!
    const validAddrIds = new Set(cleanAddresses.map((a) => a.id))
    const usableChains = jumpChains
      .filter((c) => c.hopHostIds.length > 0)
      .map((c, idx) => ({
        ...c,
        name: c.name.trim() || `跳板链 ${idx + 1}`,
        addressId: validAddrIds.has(c.addressId) ? c.addressId : defaultAddr.id,
        isDefault: c.isDefault === true
      }))
    const defaultChainId =
      usableChains.find((chain) => chain.isDefault)?.id ?? usableChains[0]?.id
    const cleanChains = usableChains.map((chain) => ({
      ...chain,
      isDefault: chain.id === defaultChainId
    }))

    const targetFolderId = folderId || null

    setInvalidKeys(new Set())
    setSaving(true)
    try {
      await onSave(host?.id ?? null, {
        alias: alias.trim(),
        hostname: defaultAddr.hostname,
        port: defaultAddr.port,
        username: defaultAcc.username,
        authMethod: defaultAcc.authMethod,
        folderId: targetFolderId,
        notes: normalizedNotes,
        addresses: cleanAddresses,
        accounts: cleanAccounts,
        jumpChains: cleanChains
      })
      onClose()
    } catch {
      triggerInvalid(['alias'])
    } finally {
      setSaving(false)
    }
  }

  const fieldInvalidClass = (key: string) =>
    `${invalidKeys.has(key) ? 'field-invalid' : ''} ${shakingKeys.has(key) ? 'field-shake' : ''}`

  const renderTestChip = (
    state: InlineTestState | undefined,
    onClick: () => void,
    ariaLabel: string
  ) => {
    const isTesting = state?.status === 'testing'
    const isOk = state?.status === 'ok'
    const isFail = state?.status === 'fail'
    return (
      <button
        type="button"
        disabled={isTesting}
        onClick={onClick}
        aria-label={ariaLabel}
        title={state?.result?.summary ?? ariaLabel}
        className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-[12.5px] font-medium tabular-nums transition-colors disabled:opacity-70 ${
          isOk
            ? 'border-[var(--status-ok-dot)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]'
            : isFail
              ? 'border-[var(--status-err-dot)]/35 bg-[var(--status-err-bg)] text-[var(--status-err-ink)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {isTesting ? (
          <ActivityRingIcon size={11} />
        ) : isOk ? (
          <StatusIcon status="success" size={12} />
        ) : isFail ? (
          <StatusIcon status="error" size={12} />
        ) : null}
        <span>{state ? state.label : '测试'}</span>
      </button>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/25 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        ref={formRef}
        noValidate
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="host-editor-title"
        className="flex max-h-[88dvh] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-popover)' }}
      >
        {view === 'basic' ? (
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-3.5">
              <div className="min-w-0">
                <h2
                  id="host-editor-title"
                  className="truncate text-[17px] font-semibold text-[var(--ink-primary)]"
                >
                  {host ? '编辑主机' : '新主机'}
                </h2>
                <p className="mt-0.5 truncate text-[12.5px] text-[var(--ink-secondary)]">
                  配置连接地址、登录方式与跳板链路
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label
                    htmlFor="he-alias"
                    className="mb-1.5 block text-[13px] font-medium text-[var(--ink-secondary)]"
                  >
                    别名
                    <span className="ml-0.5 text-[var(--status-err-dot)]" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="he-alias"
                    data-field-key="alias"
                    type="text"
                    required
                    aria-invalid={invalidKeys.has('alias') || undefined}
                    value={alias}
                    onChange={(e) => {
                      setAlias(e.target.value)
                      clearInvalid('alias')
                    }}
                    placeholder="例如：生产网关"
                    className={`h-9 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 font-mono text-[14px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none ${fieldInvalidClass('alias')}`}
                  />
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="he-folder"
                    className="mb-1.5 block text-[13px] font-medium text-[var(--ink-secondary)]"
                  >
                    目录
                  </label>
                  <Select
                    id="he-folder"
                    ariaLabel="目录"
                    value={folderId}
                    options={folderSelectOptions}
                    onChange={setFolderId}
                    size="md"
                    variant="canvas"
                    className="w-full"
                    minMenuWidth={220}
                  />
                </div>
              </div>

              <div className="min-w-0">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="he-notes"
                    className="block text-[13px] font-medium text-[var(--ink-secondary)]"
                  >
                    备注
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
                    {notes.length}/{HOST_NOTES_MAX_LENGTH}
                  </span>
                </div>
                <textarea
                  id="he-notes"
                  data-field-key="notes"
                  rows={3}
                  maxLength={HOST_NOTES_MAX_LENGTH}
                  aria-invalid={invalidKeys.has('notes') || undefined}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value)
                    clearInvalid('notes')
                  }}
                  placeholder="记录主机用途、环境、登录提示等，最多 1000 字"
                  className={`block min-h-[76px] w-full resize-y rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] leading-5 text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none ${fieldInvalidClass('notes')}`}
                />
              </div>

              {/* Multi-Address Section */}
              <section className="space-y-2">
                <div className="flex items-center gap-2">
                  <div className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    可用地址
                    <span className="ml-0.5 text-[var(--status-err-dot)]" aria-hidden="true">
                      *
                    </span>
                  </div>
                  <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
                    {addresses.length}
                  </span>
                </div>
                <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                  {addresses.map((addr) => (
                    <div key={addr.id} className="flex items-start gap-2 px-2.5 py-1.5">
                      <button
                        type="button"
                        onClick={() => setDefaultAddress(addr.id)}
                        aria-pressed={addr.isDefault}
                        title={addr.isDefault ? '当前默认地址' : '设为默认地址'}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition-colors ${
                          addr.isDefault
                            ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span
                          className={`inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border ${
                            addr.isDefault
                              ? 'border-[var(--accent)] bg-[var(--accent)]'
                              : 'border-[var(--border-control)]'
                          }`}
                        >
                          {addr.isDefault && (
                            <span className="h-1 w-1 rounded-full bg-[var(--accent-ink)]" />
                          )}
                        </span>
                        <span>默认</span>
                      </button>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="地址标签"
                          value={addr.label ?? ''}
                          onChange={(e) =>
                            setAddresses((prev) =>
                              prev.map((a) =>
                                a.id === addr.id ? { ...a, label: e.target.value } : a
                              )
                            )
                          }
                          placeholder="标签"
                          className="h-8 w-20 shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                        />
                        <input
                          type="text"
                          aria-label="IP 或域名"
                          required
                          data-field-key={`addr-host-${addr.id}`}
                          aria-invalid={invalidKeys.has(`addr-host-${addr.id}`) || undefined}
                          value={addr.hostname}
                          onChange={(e) => {
                            clearInvalid(`addr-host-${addr.id}`)
                            setAddrTests((prev) => {
                              if (!prev[addr.id]) return prev
                              const next = { ...prev }
                              delete next[addr.id]
                              return next
                            })
                            setAddresses((prev) =>
                              prev.map((a) =>
                                a.id === addr.id ? { ...a, hostname: e.target.value } : a
                              )
                            )
                          }}
                          placeholder="IP 地址或域名"
                          className={`h-8 min-w-[140px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[13px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none ${fieldInvalidClass(`addr-host-${addr.id}`)}`}
                        />
                        <input
                          type="number"
                          aria-label="端口"
                          required
                          data-field-key={`addr-port-${addr.id}`}
                          aria-invalid={invalidKeys.has(`addr-port-${addr.id}`) || undefined}
                          min={1}
                          max={65535}
                          value={addr.port || ''}
                          onChange={(e) => {
                            clearInvalid(`addr-port-${addr.id}`)
                            setAddrTests((prev) => {
                              if (!prev[addr.id]) return prev
                              const next = { ...prev }
                              delete next[addr.id]
                              return next
                            })
                            const raw = e.target.value
                            setAddresses((prev) =>
                              prev.map((a) =>
                                a.id === addr.id
                                  ? { ...a, port: raw === '' ? 0 : Number(raw) }
                                  : a
                              )
                            )
                          }}
                          className={`h-8 w-16 shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[13px] tabular-nums text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none ${fieldInvalidClass(`addr-port-${addr.id}`)}`}
                        />
                        {renderTestChip(
                          addrTests[addr.id],
                          () => void runTestAddress(addr),
                          `测试直连 ${addr.label || addr.hostname || '地址'}`
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={addresses.length <= 1}
                        onClick={() => removeAddress(addr.id)}
                        aria-label="删除地址"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setAddresses((prev) => [
                        ...prev,
                        { id: makeId('addr'), label: '', hostname: '', port: 22, isDefault: false }
                      ])
                    }
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    <PlusIcon size={13} className="text-[var(--ink-secondary)]" />
                    <span>添加地址</span>
                  </button>
                </div>
              </section>

              {/* Multi-Account Section with Route Selector for Testing */}
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="flex items-center gap-2">
                    <div className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                      登录账号
                      <span className="ml-0.5 text-[var(--status-err-dot)]" aria-hidden="true">
                        *
                      </span>
                    </div>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
                      {accounts.length}
                    </span>
                  </div>
                  {accountTestRouteOptions.length > 1 && (
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 whitespace-nowrap text-[12px] text-[var(--ink-secondary)]">
                        测试链路
                      </span>
                      <Select
                        ariaLabel="账号测试链路"
                        value={accountTestRouteId}
                        options={accountTestRouteOptions}
                        onChange={(nextRoute) => {
                          setAccountTestRouteId(nextRoute)
                          setAccTests({})
                        }}
                        size="sm"
                        variant="canvas"
                        menuLayout="stacked"
                        className="w-[210px] max-w-full"
                        minMenuWidth={380}
                      />
                    </div>
                  )}
                </div>
                <input
                  ref={keyFileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(event) => void handleKeyFileInputChange(event)}
                />
                <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                  {accounts.map((acc) => (
                    <div key={acc.id} className="px-2.5 py-1.5">
                      <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={() => setDefaultAccount(acc.id)}
                        aria-pressed={acc.isDefault}
                        title={acc.isDefault ? '当前默认账号' : '设为默认账号'}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition-colors ${
                          acc.isDefault
                            ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span
                          className={`inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border ${
                            acc.isDefault
                              ? 'border-[var(--accent)] bg-[var(--accent)]'
                              : 'border-[var(--border-control)]'
                          }`}
                        >
                          {acc.isDefault && (
                            <span className="h-1 w-1 rounded-full bg-[var(--accent-ink)]" />
                          )}
                        </span>
                        <span>默认</span>
                      </button>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="用户名"
                          required
                          data-field-key={`acc-user-${acc.id}`}
                          aria-invalid={invalidKeys.has(`acc-user-${acc.id}`) || undefined}
                          value={acc.username}
                          onChange={(e) => {
                            clearInvalid(`acc-user-${acc.id}`)
                            setAccTests((prev) => {
                              if (!prev[acc.id]) return prev
                              const next = { ...prev }
                              delete next[acc.id]
                              return next
                            })
                            setAccounts((prev) =>
                              prev.map((a) =>
                                a.id === acc.id ? { ...a, username: e.target.value } : a
                              )
                            )
                          }}
                          placeholder="用户名"
                          className={`h-8 w-28 shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[13px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none ${fieldInvalidClass(`acc-user-${acc.id}`)}`}
                        />
                        <Select
                          ariaLabel="认证方式"
                          value={acc.authMethod}
                          options={authMethodOptions}
                          onChange={(nextVal) => {
                            setAccTests((prev) => {
                              if (!prev[acc.id]) return prev
                              const next = { ...prev }
                              delete next[acc.id]
                              return next
                            })
                            setAccounts((prev) =>
                              prev.map((a) =>
                                a.id === acc.id
                                  ? { ...a, authMethod: nextVal as HostAccount['authMethod'] }
                                  : a
                              )
                            )
                            if (nextVal === 'key' && !acc.privateKey?.trim()) {
                              openKeyEditor(acc.id)
                            }
                          }}
                          size="sm"
                          variant="elevated"
                          className="w-[84px] shrink-0"
                          minMenuWidth={96}
                        />
                        {acc.authMethod === 'password' ? (
                          <input
                            type="password"
                            aria-label="密码"
                            value={acc.password ?? ''}
                            onChange={(e) => {
                              setAccTests((prev) => {
                                if (!prev[acc.id]) return prev
                                const next = { ...prev }
                                delete next[acc.id]
                                return next
                              })
                              setAccounts((prev) =>
                                prev.map((a) =>
                                  a.id === acc.id ? { ...a, password: e.target.value } : a
                                )
                              )
                            }}
                            placeholder="密码"
                            autoComplete="off"
                            className="h-8 min-w-[120px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[13px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                          />
                        ) : (
                          <input
                            type="text"
                            aria-label="私钥路径"
                            value={acc.privateKeyPath ?? ''}
                            onChange={(e) => {
                              setAccTests((prev) => {
                                if (!prev[acc.id]) return prev
                                const next = { ...prev }
                                delete next[acc.id]
                                return next
                              })
                              setAccounts((prev) =>
                                prev.map((a) =>
                                  a.id === acc.id
                                    ? {
                                        ...a,
                                        privateKeyPath: e.target.value,
                                        privateKey: undefined
                                      }
                                    : a
                                )
                              )
                            }}
                            placeholder="~/.ssh/id_ed25519"
                            className="h-8 min-w-[120px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-[13px] text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                          />
                        )}
                        {renderTestChip(
                          accTests[acc.id],
                          () => void runTestAccount(acc),
                          `测试账号 ${acc.username || '登录'}`
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={accounts.length <= 1}
                        onClick={() => removeAccount(acc.id)}
                        aria-label="删除账号"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                      >
                        <CloseIcon size={11} />
                      </button>
                      </div>
                      {acc.authMethod === 'key' && (
                        <div
                          className={`mt-2 rounded-xl border p-2.5 transition-colors ${
                            draggingKeyAccountId === acc.id
                              ? 'border-[var(--accent)] bg-[var(--accent-soft-bg)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]'
                          }`}
                          onDragOver={(event) => {
                            if (Array.from(event.dataTransfer.types).includes('Files')) {
                              event.preventDefault()
                              setDraggingKeyAccountId(acc.id)
                            }
                          }}
                          onDragLeave={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                              setDraggingKeyAccountId(null)
                            }
                          }}
                          onDrop={(event) => {
                            const file = Array.from(event.dataTransfer.files)[0]
                            if (!file) return
                            event.preventDefault()
                            setDraggingKeyAccountId(null)
                            void importPrivateKeyFile(acc.id, file)
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <PaperclipIcon
                                size={13}
                                className="shrink-0 text-[var(--ink-secondary)]"
                              />
                              <div className="min-w-0">
                                <div className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                  {acc.privateKey?.trim()
                                    ? '私钥已保存在应用内'
                                    : '拖入密钥文件，或粘贴 / 导入私钥'}
                                </div>
                                <div className="truncate text-[11px] text-[var(--ink-secondary)]">
                                  {acc.privateKey?.trim()
                                    ? summarizePrivateKey(acc.privateKey)
                                    : '支持 PEM / OpenSSH 私钥，内容仅保存在本应用'}
                                </div>
                              </div>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => void pastePrivateKey(acc.id)}
                                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                              >
                                粘贴
                              </button>
                              <button
                                type="button"
                                onClick={() => openPrivateKeyPicker(acc.id)}
                                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                              >
                                导入文件
                              </button>
                              {acc.privateKey?.trim() && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (keyEditingIds.has(acc.id)) {
                                        setKeyEditingIds((prev) => {
                                          const next = new Set(prev)
                                          next.delete(acc.id)
                                          return next
                                        })
                                      } else {
                                        openKeyEditor(acc.id)
                                      }
                                    }}
                                    className="inline-flex h-6 items-center rounded-md px-1.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                                  >
                                    {keyEditingIds.has(acc.id) ? '收起' : '编辑'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removePrivateKey(acc.id)}
                                    className="inline-flex h-6 items-center rounded-md px-1.5 text-[11.5px] text-[var(--status-err-ink)] transition-colors hover:bg-[var(--bg-hover)]"
                                  >
                                    清除
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {keyEditingIds.has(acc.id) && (
                            <textarea
                              aria-label="私钥内容"
                              value={acc.privateKey ?? ''}
                              onChange={(event) =>
                                updatePrivateKeyDraft(acc.id, event.target.value)
                              }
                              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                              spellCheck={false}
                              className="mt-2 h-24 w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-2 font-mono text-[11.5px] leading-snug text-[var(--ink-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                            />
                          )}
                          {keyErrors[acc.id] && (
                            <div className="mt-1.5 text-[11.5px] text-[var(--status-err-ink)]">
                              {keyErrors[acc.id]}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setAccounts((prev) => [
                        ...prev,
                        {
                          id: makeId('acc'),
                          username: '',
                          authMethod: 'password',
                          password: '',
                          isDefault: false
                        }
                      ])
                    }
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    <PlusIcon size={13} className="text-[var(--ink-secondary)]" />
                    <span>添加账号</span>
                  </button>
                </div>
              </section>

              {/* Advanced Section -> Dedicated Jump Chain Config Page */}
              <section className="space-y-2">
                <div className="text-[13.5px] font-semibold text-[var(--ink-primary)]">高级</div>
                <button
                  type="button"
                  onClick={() => {
                    setInvalidKeys(new Set())
                    setView('jump-chains')
                  }}
                  className="group flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                      <HostNodeIcon size={14} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13.5px] font-medium text-[var(--ink-primary)]">
                        跳板链配置
                      </span>
                      <span className="mt-0.5 block truncate text-[12px] text-[var(--ink-secondary)]">
                        {effectiveDefaultJumpChain
                          ? `默认经 ${effectiveDefaultJumpChain.name}`
                          : '配置多跳 SSH 连接路径'}
                      </span>
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] text-[var(--ink-secondary)]">
                    <span className="font-mono tabular-nums">
                      {configuredJumpCount > 0 ? `${configuredJumpCount} 条` : '直连'}
                    </span>
                    <ChevronRightIcon
                      size={13}
                      className="transition-transform group-hover:translate-x-0.5"
                    />
                  </span>
                </button>
              </section>
            </div>

            <div
              key="basic-footer"
              className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-panel)] px-5 py-3"
            >
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-xl px-3.5 text-[13.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                取消
              </button>
              <button
                key="btn-save-host"
                type="submit"
                disabled={saving}
                className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存'}
              </button>
            </div>
          </>
        ) : (
          /* Dedicated Jump Chain Configuration Sub-Page */
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setInvalidKeys(new Set())
                    setView('basic')
                  }}
                  aria-label="返回"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <ChevronLeftIcon size={15} />
                </button>
                <h2
                  id="host-editor-title"
                  className="truncate text-[17px] font-semibold text-[var(--ink-primary)]"
                >
                  跳板链配置
                </h2>
                {alias.trim() && (
                  <span className="truncate rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--ink-secondary)]">
                    {alias.trim()}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={addJumpChain}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <PlusIcon size={12} />
                  <span>添加跳板链</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <CloseIcon size={14} />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              {jumpChains.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-6 py-10 text-center">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                    <HostNodeIcon size={18} />
                  </span>
                  <p className="mt-3 text-[14px] font-medium text-[var(--ink-primary)]">
                    暂无跳板链
                  </p>
                  <p className="mt-1 text-[12.5px] text-[var(--ink-secondary)]">
                    需要经跳板机连接时，可以添加自定义跳板链；未指定时首条会作为默认链路。
                  </p>
                  <button
                    type="button"
                    onClick={addJumpChain}
                    className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--btn-solid-bg)] px-3.5 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
                  >
                    <PlusIcon size={12} />
                    <span>添加跳板链</span>
                  </button>
                </div>
              ) : (
                jumpChains.map((chain, chainIdx) => {
                  const targetAddr =
                    addresses.find((a) => a.id === chain.addressId) ?? addresses[0]
                  const nameKey = `jump-name-${chain.id}`
                  const hopsKey = `jump-hops-${chain.id}`
                  const chainTest = chainTests[chain.id]
                  const targetStepResult = chainTest?.result?.steps.find((s) => s.role === 'target')

                  return (
                    <section
                      key={chain.id}
                      aria-label={`跳板链 ${chainIdx + 1}`}
                      className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                    >
                      {/* Chain Header: index + name + test + delete */}
                      <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] font-mono text-[11.5px] font-semibold tabular-nums text-[var(--accent-soft-ink)]">
                          {chainIdx + 1}
                        </span>
                        <input
                          type="text"
                          aria-label="跳板链名称"
                          required
                          data-field-key={nameKey}
                          aria-invalid={invalidKeys.has(nameKey) || undefined}
                          value={chain.name}
                          onChange={(e) => {
                            clearInvalid(nameKey)
                            setJumpChains((prev) =>
                              prev.map((c) =>
                                c.id === chain.id ? { ...c, name: e.target.value } : c
                              )
                            )
                          }}
                          placeholder="跳板链名称 *"
                          className={`h-8 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 text-[13.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-elevated)] focus:border-[var(--accent)] focus:bg-[var(--bg-elevated)] focus:outline-none ${fieldInvalidClass(nameKey)}`}
                        />
                        <button
                          type="button"
                          aria-pressed={chain.isDefault}
                          title={chain.isDefault ? '默认连接链路' : '设为默认连接链路'}
                          onClick={() => setDefaultJumpChain(chain.id)}
                          className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-[11.5px] transition-colors ${
                            chain.isDefault
                              ? 'bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]'
                              : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          <span
                            className={`inline-flex h-3 w-3 items-center justify-center rounded-full border ${
                              chain.isDefault
                                ? 'border-[var(--accent)]'
                                : 'border-[var(--ink-secondary)]'
                            }`}
                          >
                            {chain.isDefault && (
                              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                            )}
                          </span>
                          <span>默认</span>
                        </button>
                        {renderTestChip(
                          chainTest,
                          () => void runTestJumpChain(chain),
                          `测试跳板链 ${chain.name || chainIdx + 1}`
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            clearInvalid(nameKey)
                            clearInvalid(hopsKey)
                            removeJumpChain(chain.id)
                          }}
                          aria-label={`删除跳板链 ${chain.name || chainIdx + 1}`}
                          title="删除"
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>

                      <div className="space-y-3 p-3.5">
                        {/* Target Address Picker */}
                        <div className="flex items-center gap-2.5">
                          <span className="w-14 shrink-0 text-[12.5px] font-medium text-[var(--ink-secondary)]">
                            目标地址
                          </span>
                          <Select
                            ariaLabel="跳板链目标地址"
                            value={chain.addressId}
                            options={addressSelectOptions}
                            onChange={(nextAddrId) => {
                              clearChainTest(chain.id)
                              setJumpChains((prev) =>
                                prev.map((c) =>
                                  c.id === chain.id ? { ...c, addressId: nextAddrId } : c
                                )
                              )
                            }}
                            size="sm"
                            variant="elevated"
                            mono
                            className="min-w-0 flex-1"
                            menuLayout="stacked"
                            minMenuWidth={280}
                          />
                        </div>

                        {/* Ordered Hop List with Per-Hop Test Status */}
                        <div className="space-y-1.5">
                          <div className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
                            跳板顺序
                            <span
                              className="ml-0.5 text-[var(--status-err-dot)]"
                              aria-hidden="true"
                            >
                              *
                            </span>
                          </div>

                          <div className="ml-2 space-y-1.5 border-l border-[var(--border-hairline)] pl-3.5">
                            <div className="flex h-6 items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                              <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]" />
                              <span>本机</span>
                            </div>

                            {chain.hopHostIds.map((hopId, hopIdx) => {
                              const stepRes = chainTest?.result?.steps[hopIdx]
                              return (
                                <div
                                  key={`${chain.id}-hop-${hopIdx}`}
                                  className="flex items-center gap-2"
                                >
                                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] font-mono text-[11px] font-medium leading-none tabular-nums text-[var(--ink-secondary)]">
                                    {hopIdx + 1}
                                  </span>
                                  <Select
                                    ariaLabel={`第 ${hopIdx + 1} 跳主机`}
                                    value={hopId}
                                    options={jumpHostSelectOptions}
                                    onChange={(nextHopId) => {
                                      clearChainTest(chain.id)
                                      setJumpChains((prev) =>
                                        prev.map((c) =>
                                          c.id === chain.id
                                            ? {
                                                ...c,
                                                hopHostIds: c.hopHostIds.map((id, i) =>
                                                  i === hopIdx ? nextHopId : id
                                                )
                                              }
                                            : c
                                        )
                                      )
                                    }}
                                    size="sm"
                                    variant="elevated"
                                    mono
                                    className="min-w-0 flex-1"
                                    menuLayout="stacked"
                                    minMenuWidth={280}
                                  />
                                  <StepOutcome step={stepRes} />
                                  <button
                                    type="button"
                                    disabled={hopIdx === 0}
                                    onClick={() => moveHop(chain.id, hopIdx, -1)}
                                    aria-label="上移跳板"
                                    title="上移"
                                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-25"
                                  >
                                    <ChevronDownIcon size={12} className="rotate-180" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={hopIdx === chain.hopHostIds.length - 1}
                                    onClick={() => moveHop(chain.id, hopIdx, 1)}
                                    aria-label="下移跳板"
                                    title="下移"
                                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-25"
                                  >
                                    <ChevronDownIcon size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      clearChainTest(chain.id)
                                      setJumpChains((prev) =>
                                        prev.map((c) =>
                                          c.id === chain.id
                                            ? {
                                                ...c,
                                                hopHostIds: c.hopHostIds.filter(
                                                  (_, i) => i !== hopIdx
                                                )
                                              }
                                            : c
                                        )
                                      )
                                    }}
                                    aria-label="移除跳板"
                                    title="移除"
                                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                                  >
                                    <CloseIcon size={11} />
                                  </button>
                                </div>
                              )
                            })}

                            <div
                              data-field-key={hopsKey}
                              tabIndex={-1}
                              className="focus:outline-none"
                            >
                              <Select
                                ariaLabel="添加跳板机"
                                value=""
                                placeholder="+ 添加跳板机"
                                options={jumpHostSelectOptions}
                                onChange={(nextHopId) => {
                                  if (!nextHopId) return
                                  clearInvalid(hopsKey)
                                  clearChainTest(chain.id)
                                  setJumpChains((prev) =>
                                    prev.map((c) =>
                                      c.id === chain.id
                                        ? { ...c, hopHostIds: [...c.hopHostIds, nextHopId] }
                                        : c
                                    )
                                  )
                                }}
                                size="sm"
                                variant="dashed"
                                hideCheck
                                hideChevron
                                invalid={invalidKeys.has(hopsKey)}
                                shake={shakingKeys.has(hopsKey)}
                                className="w-full"
                                menuLayout="stacked"
                                minMenuWidth={280}
                              />
                            </div>

                            <div className="flex h-6 items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
                              <span className="inline-flex min-w-0 items-center gap-2">
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                                <span className="truncate font-mono">
                                  {targetAddr
                                    ? `${targetAddr.label ? `${targetAddr.label} · ` : ''}${targetAddr.hostname || '未填地址'}:${targetAddr.port}`
                                    : '目标主机'}
                                </span>
                              </span>
                              <StepOutcome step={targetStepResult} />
                            </div>
                          </div>
                        </div>
                      </div>
                    </section>
                  )
                })
              )}
            </div>

            <div
              key="jump-footer"
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-panel)] px-5 py-3"
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-[12.5px] tabular-nums text-[var(--ink-secondary)]">
                  {configuredJumpCount > 0
                    ? `共 ${configuredJumpCount} 条${
                        effectiveDefaultJumpChain
                          ? ` · 默认：${effectiveDefaultJumpChain.name}`
                          : ''
                      }`
                    : '默认直连'}
                </span>
                {accounts.length > 1 && jumpChains.length > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-[12px] text-[var(--ink-secondary)]">测试账号</span>
                    <Select
                      ariaLabel="跳板测试账号"
                      value={jumpTestAccountId}
                      options={jumpTestAccountOptions}
                      onChange={(nextAccId) => {
                        setJumpTestAccountId(nextAccId)
                        setChainTests({})
                      }}
                      size="sm"
                      variant="canvas"
                      mono
                      menuLayout="stacked"
                      className="w-[150px] max-w-full"
                      minMenuWidth={220}
                    />
                  </div>
                )}
              </div>
              <button
                key="btn-finish-jump"
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  handleFinishJumpChains()
                }}
                className="h-9 rounded-xl bg-[var(--btn-solid-bg)] px-4 text-[13.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)]"
              >
                完成
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
