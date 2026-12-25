import { translate } from '@shared/i18n'
import { useEffect, useId, useState, type FormEvent } from 'react'
import type { CreatePortForwardInput, PortForwardCreateResult } from '@shared/ipc'
import { getDefaultHostAddress } from '@shared/host-utils'
import {
  DEFAULT_PORT_FORWARD_BIND_ADDRESS,
  PORT_FORWARD_NAME_MAX_LENGTH,
  formatPortForwardEndpoint,
  normalizePortForwardInput
} from '@shared/port-forward'
import type { HostFolder, HostRecord, PortForwardDirection } from '@shared/types'
import {
  ActivityRingIcon,
  ChevronDownIcon,
  CloseIcon,
  HostNodeIcon,
  PortForwardIcon
} from './Icons'
import { HostPickerModal } from './HostPickerModal'
import { Modal } from './Modal'

interface PortForwardCreateModalProps {
  open: boolean
  hosts: HostRecord[]
  folders: HostFolder[]
  preferredHostIds: readonly string[]
  defaultHostId?: string | null
  onClose: () => void
  onCreate: (input: CreatePortForwardInput) => Promise<PortForwardCreateResult>
}

const FIELD_CLASS =
  'h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--ink-primary)] outline-none transition-colors placeholder:text-[var(--ink-secondary)]/65 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/15'

function createModeOptions(): Array<{
  value: PortForwardDirection
  label: string
  hint: string
}> {
  return [
    {
      value: 'local',
      label: translate("本地 → 远程"),
      hint: translate("本机监听，转发到远端")
    },
    {
      value: 'remote',
      label: translate("远程 → 本地"),
      hint: translate("主机监听，回连到本机")
    }
  ]
}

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

export function PortForwardCreateModal({
  open,
  hosts,
  folders,
  preferredHostIds,
  defaultHostId = null,
  onClose,
  onCreate
}: PortForwardCreateModalProps) {
  const [name, setName] = useState('')
  const [hostId, setHostId] = useState('')
  const [hostPickerOpen, setHostPickerOpen] = useState(false)
  const [direction, setDirection] = useState<PortForwardDirection>('local')
  const [bindAddress, setBindAddress] = useState(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
  const [bindPort, setBindPort] = useState('')
  const [targetHost, setTargetHost] = useState(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
  const [targetPort, setTargetPort] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const titleId = useId()
  const hostFieldId = useId()
  const bindAddressId = useId()
  const targetHostId = useId()

  useEffect(() => {
    if (!open) {
      setHostPickerOpen(false)
      return
    }
    const availableIds = new Set(hosts.map((host) => host.id))
    const initialHostId =
      defaultHostId && availableIds.has(defaultHostId)
        ? defaultHostId
        : hosts.length === 1
          ? hosts[0]!.id
          : ''
    setHostId(initialHostId)
    setName('')
    setDirection('local')
    setBindAddress(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
    setBindPort('')
    setTargetHost(DEFAULT_PORT_FORWARD_BIND_ADDRESS)
    setTargetPort('')
    setSubmitting(false)
    setFormError(null)
    setHostPickerOpen(false)
  }, [open])

  const selectedHostId = hosts.some((host) => host.id === hostId)
    ? hostId
    : hosts.length === 1
      ? hosts[0]!.id
      : ''
  const selectedHost = hosts.find((host) => host.id === selectedHostId) ?? null
  const selectedHostAddress = selectedHost ? getDefaultHostAddress(selectedHost) : null
  const bindAddressMissing = !bindAddress.trim()
  const bindPortInvalid = !isValidPortText(bindPort)
  const targetHostMissing = !targetHost.trim()
  const targetPortInvalid = !isValidPortText(targetPort)
  const previewBind = formatPortForwardEndpoint(
    bindAddress.trim() || DEFAULT_PORT_FORWARD_BIND_ADDRESS,
    bindPort.trim() || translate("端口")
  )
  const previewTarget = formatPortForwardEndpoint(
    targetHost.trim() || translate("目标地址"),
    targetPort.trim() || translate("端口")
  )
  const preview =
    direction === 'local'
      ? translate("本机 {0} → {1} → {2}", { 0: previewBind, 1: selectedHost?.alias ?? translate("SSH 主机"), 2: previewTarget })
      : translate("{0} {1} → 本机 {2}", { 0: selectedHost?.alias ?? translate("SSH 主机"), 1: previewBind, 2: previewTarget })

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setFormError(null)
    if (!selectedHostId) {
      setFormError(translate("请选择 SSH 主机"))
      return
    }
    if (!bindAddress.trim()) {
      setFormError(
        direction === 'local' ? translate("请填写本机监听地址") : translate("请填写主机监听地址")
      )
      return
    }
    const normalized = normalizePortForwardInput({
      hostId: selectedHostId,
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
      const trimmedName = name.trim()
      const result = await onCreate({
        ...normalized.value,
        ...(trimmedName ? { name: trimmedName } : {})
      })
      if (!result.ok) {
        setFormError(result.error ?? translate("创建端口映射失败"))
        return
      }
      onClose()
    } catch {
      setFormError(translate("创建端口映射失败"))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={() => {
          if (!submitting) {
            setHostPickerOpen(false)
            onClose()
          }
        }}
        ariaLabelledBy={titleId}
        className="@container flex max-h-[min(680px,90dvh)] max-w-[520px] flex-col overflow-clip"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-panel)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft-bg)] text-[var(--accent-soft-ink)]">
              <PortForwardIcon size={15} />
            </span>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="text-[15px] font-semibold leading-snug text-[var(--ink-primary)]"
              >{translate("添加转发规则")}</h2>
              <p className="mt-0.5 text-[11.5px] text-[var(--ink-secondary)]">{translate("通过 SSH 主机建立 TCP 端口映射")}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label={translate("关闭添加转发规则弹窗")}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
            <div>
              <label
                htmlFor="port-forward-name"
                className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >{translate("名称（可选）")}</label>
              <input
                id="port-forward-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={PORT_FORWARD_NAME_MAX_LENGTH}
                placeholder={translate("例如：Confluence + Nessus 反代")}
                spellCheck={false}
                autoComplete="off"
                className={FIELD_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor={hostFieldId}
                className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >{translate("SSH 主机")}<RequiredMark />
              </label>
              <button
                type="button"
                id={hostFieldId}
                aria-label={translate("选择端口转发主机")}
                aria-haspopup="dialog"
                aria-required="true"
                aria-invalid={!selectedHost || undefined}
                onClick={() => setHostPickerOpen(true)}
                className={`${FIELD_CLASS} flex items-center justify-between gap-2 text-left ${
                  !selectedHost ? 'field-invalid' : ''
                }`}
              >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <HostNodeIcon
                    size={13}
                    className="shrink-0 text-[var(--ink-secondary)]"
                  />
                  <span
                    className={`min-w-0 flex-1 truncate ${
                      selectedHost ? '' : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {selectedHost?.alias ?? translate("选择主机")}
                  </span>
                </span>
                {selectedHostAddress && (
                  <span className="hidden max-w-[45%] shrink-0 truncate font-mono text-[11.5px] text-[var(--ink-secondary)] @[400px]:block">
                    {selectedHostAddress.hostname}:{selectedHostAddress.port}
                  </span>
                )}
                <ChevronDownIcon
                  size={12}
                  className="shrink-0 text-[var(--ink-secondary)]"
                />
              </button>
            </div>

            <div>
              <div className="mb-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">{translate("映射方向")}</div>
              <div
                role="group"
                aria-label={translate("映射方向")}
                className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-subtle)] p-1"
              >
                {createModeOptions().map((option) => {
                  const selected = direction === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setDirection(option.value)}
                      className={`rounded-lg px-2 py-1.5 text-left transition-colors ${
                        selected
                          ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] shadow-sm'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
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

            <div>
              <label
                htmlFor={bindAddressId}
                className="mb-1 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >
                {direction === 'local' ? translate("本机监听地址") : translate("主机监听地址（远端）")}
                <RequiredMark />
              </label>
              <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-2">
                <input
                  id={bindAddressId}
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
                  aria-label={translate("监听端口")}
                  value={bindPort}
                  onChange={(event) => setBindPort(onlyDigits(event.target.value))}
                  placeholder={translate("端口")}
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
                  ? translate("{0} 转发", { 0: selectedHost?.alias ?? translate("SSH 主机") })
                  : translate("{0} 回连本机", { 0: selectedHost?.alias ?? translate("SSH 主机") })}
              </span>
              <span className="h-px flex-1 bg-[var(--border-hairline)]" />
            </div>

            <div>
              <label
                htmlFor={targetHostId}
                className="mb-1 block text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >
                {direction === 'local' ? translate("目标地址（由 SSH 主机访问）") : translate("本机目标地址")}
                <RequiredMark />
              </label>
              <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-2">
                <input
                  id={targetHostId}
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
                  aria-label={translate("目标端口")}
                  value={targetPort}
                  onChange={(event) => setTargetPort(onlyDigits(event.target.value))}
                  placeholder={translate("端口")}
                  aria-required="true"
                  aria-invalid={targetPortInvalid || undefined}
                  className={`${FIELD_CLASS} ${targetPortInvalid ? 'field-invalid' : ''}`}
                />
              </div>
            </div>

            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] break-words">
              {preview}
            </div>

            {formError && (
              <p
                role="alert"
                className="rounded-lg border border-[var(--field-err-border)] bg-[var(--field-err-bg)] px-2.5 py-2 text-[12px] leading-snug text-[var(--status-err-ink)]"
              >
                {formError}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-panel)] px-4 py-3">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
            >{translate("取消")}</button>
            <button
              type="submit"
              disabled={submitting || !selectedHostId}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-[var(--btn-solid-bg)] px-3.5 text-[12.5px] font-medium text-[var(--btn-solid-ink)] transition-colors hover:bg-[var(--btn-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {submitting && <ActivityRingIcon size={12} />}
              {submitting ? translate("添加中…") : translate("添加并启用")}
            </button>
          </div>
        </form>
      </Modal>

      <HostPickerModal
        open={open && hostPickerOpen}
        hosts={hosts}
        folders={folders}
        initialSelectedHostIds={selectedHostId ? [selectedHostId] : []}
        preferredHostIds={preferredHostIds}
        selectionMode="single"
        onClose={() => setHostPickerOpen(false)}
        onConfirm={(hostIds) => {
          setHostId(hostIds[0] ?? '')
          setHostPickerOpen(false)
        }}
      />
    </>
  )
}
