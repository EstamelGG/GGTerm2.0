import { randomUUID } from 'node:crypto'
import { buildFolderPath, getHostAddresses, resolveHostConnectionTarget } from '@shared/host-utils'
import { formatPortForwardEndpoint } from '@shared/port-forward'
import type { ParsedComposerInput } from '@shared/composer-directives'
import type { ChatMessage, HostLocation, HostRecord, MessagePart, UserChoiceOption } from '@shared/types'
import type { GGTermDatabase } from '../db/database'
import type { ToolFailure } from './tool-runtime'
import type { UserChoiceGate } from './user-choice-gate'

type Endpoint = Pick<HostLocation, 'hostname' | 'port'>
type Binding = { addressId?: string; username?: string; endpoint?: Endpoint }
type Prompt = {
  threadId: string
  messageId: string
  gate: UserChoiceGate
  db: Pick<GGTermDatabase, 'listHosts' | 'listFolders'>
  upsertPart: (part: MessagePart) => void
  abortSignal?: AbortSignal
}

const reject = (error: string): ToolFailure => ({ ok: false, status: 'rejected', error })

function sameEndpoint(a: Endpoint, b: Endpoint) {
  return a.hostname === b.hostname && a.port === b.port
}

function previousTargets(history: readonly ChatMessage[], messageId: string) {
  // Only the immediately preceding completed turn. Never use the last finishing
  // parallel call, model text, resource grants, inventory reads or jump hosts.
  const previous = history.findLast(m => m.role === 'assistant' && m.id !== messageId)
  const result = new Map<string, Binding & { incomplete: boolean }>()
  if (!previous || previous.isStreaming || previous.status === 'failed') return result
  for (const part of previous.parts) {
    if (part.type !== 'execution-badge' && part.type !== 'approval-request') continue
    if (part.status === 'rejected' || part.status === 'pending') continue
    if (!part.hostId || !part.hostLocation || !part.toolName ||
        !/^(exec_command|run_background_command|write_stdin|close_exec_session|test_host_connection|create_port_forward|sftp_.*)$/.test(part.toolName)) continue
    const seen = result.get(part.hostId)
    // A failed second host still makes "check again" ambiguous. Retain it as
    // a candidate, but never let an incomplete execution authorize a follow-up.
    const incomplete = Boolean(seen?.incomplete) || (part.status !== 'completed' && part.status !== 'executed')
    const mixed = seen && (!seen.endpoint || !sameEndpoint(seen.endpoint, part.hostLocation))
    result.set(part.hostId, { incomplete, endpoint: mixed ? undefined : part.hostLocation })
  }
  return result
}

/** One instance per user turn, shared with its children. This never grants SSH access. */
export class HostTargetGate {
  private readonly bindings = new Map<string, Binding>()
  private readonly previous = new Map<string, Binding>()
  private readonly refused = new Set<string>()
  private pending?: Promise<void>
  private cancelled = false
  private explicit = false
  private selectedGroup?: string[]

  constructor(private readonly prompt?: Prompt) {}

  /** Configured IDs for non-interactive jobs. Jump dependencies are not targets. */
  static fixed(ids: Iterable<string>) {
    const gate = new HostTargetGate()
    for (const id of ids) gate.bindings.set(id, {})
    return gate
  }

  static forTurn(prompt: Prompt, parsed: ParsedComposerInput | undefined, history: readonly ChatMessage[],
    hosts: readonly HostRecord[], scheduledIds?: readonly string[]) {
    const gate = scheduledIds ? HostTargetGate.fixed(scheduledIds) : new HostTargetGate(prompt)
    if (scheduledIds?.some(id => !hosts.some(h => h.id === id))) {
      throw new Error('计划任务主机已失效，请重新选择。')
    }
    if (parsed?.mentionedHostIds.length) gate.bindings.clear()
    if (parsed?.hostMentionError) throw new Error(parsed.hostMentionError)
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
      const prior = gate.bindings.get(host.id)
      if (prior && (prior.addressId !== addr.id || prior.username !== m.requestedUsername)) {
        throw new Error('同一台主机引用了不同地址或账号，请分开操作。')
      }
      gate.explicit = true
      gate.bindings.set(host.id, { addressId: addr.id, endpoint: addr, username: m.requestedUsername })
    }
    if (gate.explicit || scheduledIds) return gate
    if (parsed?.hasUnresolvedMention || parsed?.mentions.some(m => m.kind === 'adhoc-host')) return gate
    const previous = previousTargets(history, prompt.messageId)
    for (const [id, binding] of previous) {
      const host = hosts.find(h => h.id === id)
      const { endpoint } = binding
      const addresses = host && endpoint ? getHostAddresses(host).filter(a => sameEndpoint(a, endpoint)) : []
      if (previous.size === 1 && !binding.incomplete && addresses.length === 1) {
        gate.bindings.set(id, { endpoint, addressId: addresses[0]!.id })
      } else {
        gate.previous.set(id, binding)
      }
    }
    return gate
  }

  get blocksLocalShell() {
    return this.explicit
  }

  // A single proposed call may have led the user to select the whole previous
  // group. Return that decision with the result without duplicating the command.
  get confirmedGroup(): readonly string[] | undefined {
    return this.selectedGroup
  }

  binding(id: string) {
    return this.bindings.get(id)
  }

  private mismatch(id: string) {
    return reject('本轮未确认目标 ' + id + '。已确定的主机 ID：' +
      ([...this.bindings.keys()].join('、') || '无') + '。不要将原命令自动改发到其他主机。')
  }

  // Synchronous fast path also keeps approval registration atomic for known hosts.
  check(id: string, endpoint?: Endpoint): ToolFailure | undefined {
    const binding = this.bindings.get(id)
    if (!binding) return this.mismatch(id)
    if (binding.endpoint && endpoint && !sameEndpoint(binding.endpoint, endpoint)) {
      return reject('执行地址与已确认的主机地址不同，请重新选择目标地址。')
    }
  }

  async confirm(id: string, endpoint: Endpoint | undefined, signal?: AbortSignal): Promise<ToolFailure | undefined> {
    if (this.bindings.has(id)) return this.check(id, endpoint)
    if (!this.prompt || this.cancelled || this.refused.has(id)) return this.mismatch(id)
    // A concurrent request can only use an ID included in the actual answer.
    if (!this.pending) {
      this.pending = this.ask(this.prompt, id, endpoint, signal).finally(() => { this.pending = undefined })
    }
    await this.pending
    return this.check(id, endpoint)
  }

  private async ask(prompt: Prompt, id: string, endpoint: Endpoint | undefined, signal?: AbortSignal) {
    const hosts = new Map(prompt.db.listHosts().map(h => [h.id, h]))
    const folders = new Map(prompt.db.listFolders().map(f => [f.id, f]))
    const ids = new Set([...this.previous.keys(), ...this.bindings.keys(), id])
    const choices = new Map<string, Binding>()
    const options: UserChoiceOption[] = []
    for (const candidate of ids) {
      const host = hosts.get(candidate)
      if (!host) continue
      const requested = candidate === id ? endpoint :
        (this.bindings.get(candidate) ?? this.previous.get(candidate))?.endpoint
      const address = requested
        ? getHostAddresses(host).find(a => sameEndpoint(a, requested))
        : resolveHostConnectionTarget(host).address
      if (!address) continue
      choices.set(candidate, { addressId: address.id, endpoint: address })
      options.push({
        id: 'host:' + candidate, label: host.alias,
        description: [buildFolderPath(folders, host.folderId), formatPortForwardEndpoint(address.hostname, address.port), candidate].join(' · ')
      })
    }
    if (!choices.has(id)) return
    if (this.previous.size > 1 && [...this.previous].every(([key, prior]) => {
      const current = choices.get(key)?.endpoint
      return current && prior.endpoint && sameEndpoint(current, prior.endpoint)
    })) {
      options.unshift({ id: 'previous', label: '上一轮的全部主机', description: [...this.previous.keys()].join('、') })
    }
    options.push({ id: 'cancel', label: '取消本次操作' })
    const part = {
      id: 'part-target-' + randomUUID(), toolCallId: 'target-' + randomUUID(),
      type: 'user-choice-request' as const, status: 'pending' as const, hostTargetChoice: true,
      title: '确认执行主机',
      question: this.bindings.size
        ? `请求在本轮增加「${hosts.get(id)!.alias}」(${id})。请选择要操作的主机，已确认的目标仍然有效。`
        : '请确认本次操作的目标主机。',
      options, allowOther: false
    }
    const response = prompt.gate.waitForResponse({
      threadId: prompt.threadId, messageId: prompt.messageId,
      toolCallId: part.toolCallId, question: part.question, options, allowOther: false
    }, signal && prompt.abortSignal ? AbortSignal.any([signal, prompt.abortSignal]) : signal ?? prompt.abortSignal)
    prompt.upsertPart(part)
    const answer = await response
    if (answer.outcome !== 'answered' || !answer.selectedOptionId || answer.selectedOptionId === 'cancel') {
      this.cancelled = true
      prompt.upsertPart({ ...part, status: 'cancelled' })
      return
    }
    const selected = answer.selectedOptionId === 'previous'
      ? [...this.previous.keys()] : [answer.selectedOptionId.slice('host:'.length)]
    this.explicit = true
    this.selectedGroup = selected.length > 1 ? selected : undefined
    for (const key of selected) {
      const choice = choices.get(key)
      if (choice && !this.bindings.has(key)) this.bindings.set(key, choice)
    }
    for (const key of choices.keys()) if (!this.bindings.has(key)) this.refused.add(key)
    this.previous.clear()
    prompt.upsertPart({
      ...part, status: 'answered',
      answer: options.filter(o => selected.some(key => o.id === 'host:' + key))
        .map(o => [o.label, o.description].join(' · ')).join('；'),
      selectedOptionId: answer.selectedOptionId, answeredAt: Date.now()
    })
  }
}
