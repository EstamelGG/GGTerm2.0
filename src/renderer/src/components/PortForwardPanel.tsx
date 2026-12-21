import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type {
  CreatePortForwardInput,
  PortForwardCloseResult,
  PortForwardCreateResult
} from '@shared/ipc'
import { getDefaultHostAddress } from '@shared/host-utils'
import {
  DEFAULT_PORT_FORWARD_BIND_ADDRESS,
  describePortForwardDirection,
  describePortForwardEndpoint,
  formatPortForwardEndpoint,
  normalizePortForwardInput
} from '@shared/port-forward'
import type {
  HostRecord,
  PortForwardDirection,
  PortForwardRecord
} from '@shared/types'
import {
  ActivityRingIcon,
  AlertCircleIcon,
  CloseIcon,
  PortForwardIcon,
  RefreshIcon
} from './Icons'
import { Select } from './Select'

interface PortForwardPanelProps {
  hosts: HostRecord[]
  preferredHostIds: readonly string[]
  defaultHostId?: string | null
  forwards: PortForwardRecord[]
  loading: boolean
  error?: string | null
  onCreate: (input: CreatePortForwardInput) => Promise<PortForwardCreateResult>
  onCloseForward: (forwardId: string) => Promise<PortForwardCloseResult>
  onRefresh: () => Promise<void> | void
}

const FIELD_CLASS =
  'h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/15'

const MODE_OPTIONS: Array<{
  value: PortForwardDirection
  label: string
  hint: string
}> = [
  {
    value: 'local',
    label: '本地 → 远程',
    hint: '本机监听，转发到远端'
  },
  {
    value: 'remote',
    label: '远程 → 本地',
    hint: '主机监听，回连到本机'
  }
]

function onlyDigits(value: string): string {
  return value.replace(/[^\d]/g, '').slice(0, 5)
}

function isValidPortText(value: string): boolean {
  if (!value.trim()) return false
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function RequiredMark() {
  return (
    <span
      aria-hidden="true"
      className="ml-0.5 font-semibold text-[var(--status-err-dot)]"
    >
      *
    </span>
  )
}

export function PortForwardPanel({
  hosts,
  preferredHostIds,
  defaultHostId = null,
  forwards,
  loading,
  error: externalError = null,
  onCreate,
  onCloseForward,
  onRefresh
}: PortForwardPanelProps) {
  const [hostId, setHostId] = useState('')
  const [direction, setDirection] = useState<PortForwardDirection>('local')
  const [bindAddress, setBindAddress] = useState(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
  const [bindPort, setBindPort] = useState('')
  const [targetHost, setTargetHost] = useState(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
  const [targetPort, setTargetPort] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [closingId, setClosingId] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const lastDefaultHostRef = useRef<string | null>(null)

  useEffect(() => {
    const nextDefault =
      defaultHostId && hosts.some((host) => host.id === defaultHostId)
        ? defaultHostId
        : null
    if (nextDefault && nextDefault !== lastDefaultHostRef.current) {
      setHostId(nextDefault)
    }
    lastDefaultHostRef.current = nextDefault
  }, [defaultHostId, hosts])

  useEffect(() => {
    if (!hostId && hosts.length === 1) {
      setHostId(hosts[0]!.id)
    } else if (hostId && hosts.length > 0 && !hosts.some((host) => host.id === hostId)) {
      setHostId('')
    }
  }, [hostId, hosts])

  const hostOptions = useMemo(() => {
    const preferred = new Set(preferredHostIds)
    return [...hosts]
      .sort((left, right) => {
        const leftRank = preferred.has(left.id) ? 0 : 1
        const rightRank = preferred.has(right.id) ? 0 : 1
        if (leftRank !== rightRank) return leftRank - rightRank
        return left.alias.localeCompare(right.alias, 'zh-CN')
      })
      .map((host) => {
        const address = getDefaultHostAddress(host)
        return {
          value: host.id,
          label: host.alias,
          triggerLabel: host.alias,
          sublabel: `${address.hostname}:${address.port}`
        }
      })
  }, [hosts, preferredHostIds])

  const selectedHost = hosts.find((host) => host.id === hostId) ?? null
  const bindAddressMissing = !bindAddress.trim()
  const bindPortInvalid = !isValidPortText(bindPort)
  const targetHostMissing = !targetHost.trim()
  const targetPortInvalid = !isValidPortText(targetPort)
  const sortedForwards = useMemo(() => {
    const rank: Record<PortForwardRecord['status'], number> = {
      active: 0,
      starting: 1,
      error: 2
    }
    return [...forwards].sort((left, right) => {
      const statusDiff = rank[left.status] - rank[right.status]
      return statusDiff !== 0 ? statusDiff : right.createdAt - left.createdAt
    })
  }, [forwards])

  const previewBind = formatPortForwardEndpoint(
    bindAddress.trim() || DEFAULT_PORT_FORWARD_BIND_ADDRESS,
    bindPort.trim() || '端口'
  )
  const previewTarget = formatPortForwardEndpoint(
    targetHost.trim() || '目标地址',
    targetPort.trim() || '端口'
  )
  const preview =
    direction === 'local'
      ? `本机 ${previewBind} → ${selectedHost?.alias ?? 'SSH 主机'} → ${previewTarget}`
      : `${selectedHost?.alias ?? 'SSH 主机'} ${previewBind} → 本机 ${previewTarget}`

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setFormError(null)
    if (!bindAddress.trim()) {
      setFormError(
        direction === 'local' ? '请填写本机监听地址' : '请填写主机监听地址'
      )
      return
    }
    const normalized = normalizePortForwardInput({
      hostId,
      direction,
      bindAddress,
      bindPort: Number(bindPort),
      targetHost,
      targetPort: Number(targetPort)
    })
    if (!normalized.ok) {
      setFormError(normalized.error)
      return
    }
    setSubmitting(true)
    try {
      const result = await onCreate(normalized.value)
      if (!result.ok) {
        setFormError(result.error ?? '创建端口映射失败')
        return
      }
      setBindPort('')
      setTargetPort('')
    } catch {
      setFormError('创建端口映射失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleCloseForward = async (forwardId: string) => {
    if (closingId) return
    setFormError(null)
    setClosingId(forwardId)
    try {
      const result = await onCloseForward(forwardId)
      if (!result.ok) setFormError(result.error ?? '停止端口映射失败')
    } catch {
      setFormError('停止端口映射失败')
    } finally {
      setClosingId(null)
    }
  }

  const shownError = formError ?? externalError

  return (
    <div className="mx-auto w-full max-w-[680px] p-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-primary)]">
          <PortForwardIcon size={15} />
        </span>
        <div className="min-w-0">
          <h2 className="text-[14.5px] font-semibold text-[var(--ink-primary)]">端口转发</h2>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
            通过 SSH 主机建立 TCP 端口映射。映射会保持运行，直到手动停止或退出应用。
          </p>
        </div>
      </div>

      {hosts.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-5 text-center text-[13px] text-[var(--ink-secondary)]">
          还没有可用主机，请先在「主机资产」中添加主机。
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="mt-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/45 p-3.5"
        >
          <div>
            <label
              htmlFor="port-forward-host"
              className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
            >
              SSH 主机
              <RequiredMark />
            </label>
            <Select
              id="port-forward-host"
              ariaLabel="选择端口转发主机"
              value={hostId}
              options={hostOptions}
              placeholder="选择主机"
              onChange={setHostId}
              size="sm"
              variant="elevated"
              className="w-full"
              minMenuWidth={260}
              menuLayout="stacked"
              ariaRequired
              invalid={!selectedHost}
            />
          </div>

          <div className="mt-3">
            <div className="mb-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
              映射方向
            </div>
            <div
              role="group"
              aria-label="映射方向"
              className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-subtle)] p-1"
            >
              {MODE_OPTIONS.map((option) => {
                const selected = direction === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setDirection(option.value)}
                    className={`rounded-lg px-2 py-1.5 text-left transition-colors ${
                      selected
                        ? 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-sm'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="block text-[12.5px] font-medium">{option.label}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-snug opacity-75">
                      {option.hint}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="mt-3 space-y-2.5">
            <div>
              <label
                htmlFor="port-forward-bind-address"
                className="mb-1 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >
                {direction === 'local' ? '本机监听地址' : '主机监听地址（远端）'}
                <RequiredMark />
              </label>
              <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-2">
                <input
                  id="port-forward-bind-address"
                  type="text"
                  value={bindAddress}
                  onChange={(event) => setBindAddress(event.target.value)}
                  placeholder={DEFAULT_PORT_FORWARD_BIND_ADDRESS}
                  spellCheck={false}
                  autoComplete="off"
                  aria-required="true"
                  aria-invalid={bindAddressMissing || undefined}
                  className={`${FIELD_CLASS} ${bindAddressMissing ? 'field-invalid' : ''}`}
                />
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="监听端口"
                  value={bindPort}
                  onChange={(event) => setBindPort(onlyDigits(event.target.value))}
                  placeholder="端口"
                  aria-required="true"
                  aria-invalid={bindPortInvalid || undefined}
                  className={`${FIELD_CLASS} ${bindPortInvalid ? 'field-invalid' : ''}`}
                />
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
              <span className="h-px flex-1 bg-[var(--border-hairline)]" />
              <span className="max-w-[55%] truncate">
                {direction === 'local'
                  ? `${selectedHost?.alias ?? 'SSH 主机'} 转发`
                  : `${selectedHost?.alias ?? 'SSH 主机'} 回连本机`}
              </span>
              <span className="h-px flex-1 bg-[var(--border-hairline)]" />
            </div>

            <div>
              <label
                htmlFor="port-forward-target-host"
                className="mb-1 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >
                {direction === 'local' ? '目标地址（由 SSH 主机访问）' : '本机目标地址'}
                <RequiredMark />
              </label>
              <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-2">
                <input
                  id="port-forward-target-host"
                  type="text"
                  value={targetHost}
                  onChange={(event) => setTargetHost(event.target.value)}
                  placeholder={DEFAULT_PORT_FORWARD_BIND_ADDRESS}
                  spellCheck={false}
                  autoComplete="off"
                  aria-required="true"
                  aria-invalid={targetHostMissing || undefined}
                  className={`${FIELD_CLASS} ${targetHostMissing ? 'field-invalid' : ''}`}
                />
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="目标端口"
                  value={targetPort}
                  onChange={(event) => setTargetPort(onlyDigits(event.target.value))}
                  placeholder="端口"
                  aria-required="true"
                  aria-invalid={targetPortInvalid || undefined}
                  className={`${FIELD_CLASS} ${targetPortInvalid ? 'field-invalid' : ''}`}
                />
              </div>
            </div>
          </div>

          <div className="mt-3 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] break-words">
            {preview}
          </div>

          {shownError && (
            <p role="alert" className="mt-2 text-[12px] leading-snug text-[var(--status-err-ink)]">
              {shownError}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting || !hostId}
            className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3 text-[13px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting && <ActivityRingIcon size={12} />}
            {submitting ? '创建中…' : '创建映射'}
          </button>
        </form>
      )}

      <section className="mt-5" aria-label="当前端口映射">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">当前映射</h3>
            <span className="font-mono text-[11.5px] tabular-nums text-[var(--ink-secondary)]">
              {forwards.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            aria-label="刷新端口映射"
            title="刷新"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
          >
            <RefreshIcon size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {loading && forwards.length === 0 ? (
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-[var(--border-hairline)] px-3 py-3 text-[12.5px] text-[var(--ink-secondary)]">
            <ActivityRingIcon size={12} />
            <span>读取端口映射…</span>
          </div>
        ) : sortedForwards.length === 0 ? (
          <div className="mt-2 rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-4 text-center text-[12.5px] text-[var(--ink-secondary)]">
            暂无端口映射
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {sortedForwards.map((forward) => {
              const closing = closingId === forward.id
              const active = forward.status === 'active'
              const failed = forward.status === 'error'
              return (
                <div
                  key={forward.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {forward.status === 'starting' ? (
                          <ActivityRingIcon
                            size={11}
                            className="shrink-0 text-[var(--accent-link)]"
                          />
                        ) : failed ? (
                          <AlertCircleIcon
                            size={12}
                            className="shrink-0 text-[var(--status-err-dot)]"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok-dot)]"
                          />
                        )}
                        <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {forward.hostAlias}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                          {describePortForwardDirection(forward.direction)}
                        </span>
                        <span className="text-[10.5px] text-[var(--ink-secondary)]">
                          {active ? '运行中' : failed ? '异常' : '连接中'}
                        </span>
                      </div>
                      <div className="mt-1 break-all font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                        {describePortForwardEndpoint(forward)}
                      </div>
                      {forward.error && (
                        <p className="mt-1 text-[11.5px] leading-snug text-[var(--status-err-ink)]">
                          {forward.error}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCloseForward(forward.id)}
                      disabled={closingId !== null}
                      aria-label={failed ? `移除映射 ${forward.id}` : `停止映射 ${forward.id}`}
                      title={failed ? '移除记录' : '停止映射'}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {closing ? <ActivityRingIcon size={11} /> : <CloseIcon size={11} />}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
