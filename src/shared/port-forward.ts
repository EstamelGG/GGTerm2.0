import { translate } from './i18n'
import type { PortForwardDirection, PortForwardRecord } from './types'

export const DEFAULT_PORT_FORWARD_BIND_ADDRESS = '127.0.0.1'
export const PORT_FORWARD_NAME_MAX_LENGTH = 100

export function normalizePortForwardName(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, PORT_FORWARD_NAME_MAX_LENGTH)
}

export interface PortForwardInputLike {
  hostId: string
  direction: string
  bindAddress?: string
  bindPort: number
  targetHost: string
  targetPort: number
}

export interface NormalizedPortForwardInput {
  hostId: string
  direction: PortForwardDirection
  bindAddress: string
  bindPort: number
  targetHost: string
  targetPort: number
}

export type NormalizePortForwardResult =
  | { ok: true; value: NormalizedPortForwardInput }
  | { ok: false; error: string }

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

export function normalizePortForwardInput(
  input: PortForwardInputLike
): NormalizePortForwardResult {
  const hostId = input.hostId?.trim() ?? ''
  if (!hostId) return { ok: false, error: translate("请选择 SSH 主机") }
  if (input.direction !== 'local' && input.direction !== 'remote') {
    return { ok: false, error: translate("映射方向无效") }
  }
  const direction: PortForwardDirection = input.direction
  const bindAddress =
    input.bindAddress?.trim() || DEFAULT_PORT_FORWARD_BIND_ADDRESS
  if (bindAddress.length > 255) {
    return { ok: false, error: translate("监听地址过长") }
  }
  const targetHost = input.targetHost?.trim() ?? ''
  if (!targetHost) {
    return {
      ok: false,
      error: direction === 'local' ? translate("请填写目标地址") : translate("请填写本机目标地址")
    }
  }
  if (targetHost.length > 255) {
    return { ok: false, error: translate("目标地址过长") }
  }
  if (!isValidPort(input.bindPort)) {
    return {
      ok: false,
      error: direction === 'local' ? translate("本地监听端口需为 1-65535") : translate("远端监听端口需为 1-65535")
    }
  }
  if (!isValidPort(input.targetPort)) {
    return {
      ok: false,
      error: direction === 'local' ? translate("目标端口需为 1-65535") : translate("本机目标端口需为 1-65535")
    }
  }
  return {
    ok: true,
    value: {
      hostId,
      direction,
      bindAddress,
      bindPort: input.bindPort,
      targetHost,
      targetPort: input.targetPort
    }
  }
}

export function formatPortForwardEndpoint(
  address: string,
  port: number | string
): string {
  const host = address.trim() || DEFAULT_PORT_FORWARD_BIND_ADDRESS
  const formattedHost =
    host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${formattedHost}:${port}`
}

export function describePortForwardEndpoint(
  forward: Pick<
    PortForwardRecord,
    'bindAddress' | 'bindPort' | 'targetHost' | 'targetPort'
  >
): string {
  return `${formatPortForwardEndpoint(
    forward.bindAddress,
    forward.bindPort
  )} → ${formatPortForwardEndpoint(forward.targetHost, forward.targetPort)}`
}

export function describePortForward(
  forward: Pick<
    PortForwardRecord,
    'direction' | 'hostAlias' | 'bindAddress' | 'bindPort' | 'targetHost' | 'targetPort'
  >
): string {
  if (forward.direction === 'local') {
    return translate("本机 {0} → {1} → {2}", { 0: formatPortForwardEndpoint(
      forward.bindAddress,
      forward.bindPort
    ), 1: forward.hostAlias, 2: formatPortForwardEndpoint(
      forward.targetHost,
      forward.targetPort
    ) })
  }
  return translate("{0} {1} → 本机 {2}", { 0: forward.hostAlias, 1: formatPortForwardEndpoint(
    forward.bindAddress,
    forward.bindPort
  ), 2: formatPortForwardEndpoint(forward.targetHost, forward.targetPort) })
}

export function describePortForwardDirection(
  direction: PortForwardDirection
): string {
  return direction === 'local' ? translate("本地 → 远程") : translate("远程 → 本地")
}
