import { resolveHostConnectionTarget } from '@shared/host-utils'
import type { ParsedComposerInput } from '@shared/composer-directives'
import type { HostLocation, HostRecord } from '@shared/types'
import type { ToolFailure } from './tool-runtime'

type Endpoint = Pick<HostLocation, 'hostname' | 'port'>
type Binding = { addressId?: string; username?: string; endpoint?: Endpoint }

function sameEndpoint(a: Endpoint, b: Endpoint) {
  return a.hostname === b.hostname && a.port === b.port
}

/** Only explicit mentions and scheduled jobs narrow the normal resource permissions. */
export class HostTargetGate {
  private constructor(
    private readonly bindings?: ReadonlyMap<string, Binding>,
    readonly blocksLocalShell = false
  ) {}

  /** An empty schedule permits no remote targets, including jump hosts. */
  static fixed(ids: Iterable<string>) {
    const bindings = new Map<string, Binding>()
    for (const id of ids) bindings.set(id, {})
    return new HostTargetGate(bindings)
  }

  static forTurn(
    parsed: ParsedComposerInput | undefined,
    hosts: readonly HostRecord[],
    scheduledIds?: readonly string[]
  ) {
    if (parsed?.hostMentionError) throw new Error(parsed.hostMentionError)
    if (scheduledIds?.some(id => !hosts.some(h => h.id === id))) {
      throw new Error('计划任务主机已失效，请重新选择。')
    }

    const bindings = new Map<string, Binding>()
    for (const m of parsed?.mentions ?? []) {
      if (m.kind !== 'host') continue
      const host = hosts.find(h => h.id === m.hostId)
      if (!host || (scheduledIds && !scheduledIds.includes(m.hostId))) {
        throw new Error('引用的主机已不可用或不在计划任务的执行范围内，请重新选择主机。')
      }
      const addr = resolveHostConnectionTarget(host, { addressId: m.matchedAddressId }).address
      if (!sameEndpoint(addr, m) || (m.matchedAddressId && addr.id !== m.matchedAddressId)) {
        throw new Error('所选主机地址已变更，请重新选择主机。')
      }
      const prior = bindings.get(host.id)
      if (prior && (prior.addressId !== addr.id || prior.username !== m.requestedUsername)) {
        throw new Error('同一台主机引用了不同地址或账号，请分开操作。')
      }
      bindings.set(host.id, { addressId: addr.id, endpoint: addr, username: m.requestedUsername })
    }
    if (bindings.size) return new HostTargetGate(bindings, true)
    return scheduledIds ? HostTargetGate.fixed(scheduledIds) : new HostTargetGate()
  }

  binding(id: string) {
    return this.bindings?.get(id)
  }

  check(id: string, endpoint?: Endpoint): ToolFailure | undefined {
    if (!this.bindings) return
    const binding = this.bindings.get(id)
    if (!binding) {
      return {
        ok: false, status: 'rejected',
        error: `主机 ${id} 不在本轮指定的目标范围内。允许的主机 ID：${[...this.bindings.keys()].join('、') || '无'}。`
      }
    }
    if (binding.endpoint && endpoint && !sameEndpoint(binding.endpoint, endpoint)) {
      return { ok: false, status: 'rejected', error: '执行地址与指定的主机地址不一致。' }
    }
  }
}
