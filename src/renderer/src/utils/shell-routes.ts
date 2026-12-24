import { translate } from '@shared/i18n'
import {
  getDefaultHostAddress,
  getHostAddresses,
  getHostJumpChains
} from '@shared/host-utils'
import type { HostAddress, HostRecord } from '@shared/types'

export interface ShellRouteOption {
  id: string
  kind: 'direct' | 'jump'
  targetId: string
  label: string
  routeName: string
  addressLabel: string
  detail: string
  sublabel: string
  address: HostAddress
  hopHostIds: string[]
  hostname: string
  port: number
}

/**
 * Builds the connection route list for a host. Direct routes always come first,
 * with the default address first, so users can always switch back from a jump
 * chain to a direct connection.
 */
export function buildShellRouteOptions(
  activeHost: HostRecord,
  allHosts: readonly HostRecord[],
  hosts: readonly HostRecord[],
  defaultRouteId: string
): ShellRouteOption[] {
  const hostMap = new Map((allHosts.length > 0 ? allHosts : hosts).map((h) => [h.id, h.alias]))
  const addrs = getHostAddresses(activeHost)
  const defaultAddr = getDefaultHostAddress(activeHost)
  const orderedAddrs = [defaultAddr, ...addrs.filter((a) => a.id !== defaultAddr.id)]
  const addrMap = new Map(addrs.map((a) => [a.id, a]))
  const list: ShellRouteOption[] = orderedAddrs.map((addr) => {
    const routeId = `direct:${addr.id}`
    return {
      id: routeId,
      kind: 'direct' as const,
      targetId: addr.id,
      label: translate("直连 · {0}", { 0: addr.label || addr.hostname }),
      routeName: translate("直连"),
      addressLabel: addr.label || addr.hostname,
      detail: `${addr.hostname}:${addr.port}`,
      sublabel: `${routeId === defaultRouteId ? (translate("默认 ·") + " ") : ''}${addr.hostname}:${addr.port}`,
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
      kind: 'jump' as const,
      targetId: chain.id,
      label: `${chain.name} (${hops || translate("直连")} → ${targetAddr.label || targetAddr.hostname})`,
      routeName: chain.name.trim() || translate("跳板"),
      addressLabel: targetAddr.label || targetAddr.hostname,
      detail: routeDetail,
      sublabel: `${routeId === defaultRouteId ? (translate("默认 ·") + " ") : ''}${routeDetail}`,
      address: targetAddr,
      hopHostIds: chain.hopHostIds,
      hostname: targetAddr.hostname,
      port: targetAddr.port
    })
  }
  return list
}

export function describeShellRouteDetail(
  route: ShellRouteOption,
  allHosts: readonly HostRecord[]
): string {
  const target = `${route.hostname}:${route.port}`
  if (route.kind === 'direct') return `→ ${target}`
  const aliasById = new Map(allHosts.map((host) => [host.id, host.alias]))
  const hops = route.hopHostIds.map((id) => aliasById.get(id) ?? id)
  const via = hops.length > 0
    ? translate("{0}（{1}）", { 0: route.routeName, 1: hops.join(' → ') })
    : route.routeName
  return `${via} → ${target}`
}
