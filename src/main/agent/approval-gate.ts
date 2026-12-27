import type { SessionResourceAuthorization } from '@shared/types'

export interface ApprovalScope {
  threadId: string
  messageId: string
  runId?: string
}

export interface ApprovalRequestContext extends ApprovalScope {
  toolCallId: string
  toolName?: string
  hostId: string
  hostAlias: string
  command: string
  summary?: string
  reason: string
  category: 'readonly' | 'mutation'
  forceApproval?: boolean
}

type ApprovalOutcome =
  | { decision: 'approved' }
  | { decision: 'rejected'; rejectionReason?: string }

interface PendingApproval {
  context: ApprovalRequestContext
  resolve: (outcome: ApprovalOutcome) => void
}

interface ApprovalCall extends ApprovalScope {
  active: boolean
  pending?: PendingApproval
  decision?: ApprovalOutcome['decision']
}

function callKey(toolCallId: string, scope: ApprovalScope): string {
  return JSON.stringify([scope.threadId, scope.messageId, toolCallId])
}

function sameMessage(left: ApprovalScope, right: ApprovalScope): boolean {
  return left.threadId === right.threadId && left.messageId === right.messageId
}

const READONLY_PREFIXES = [
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'awk',
  'sed -n',
  'ps',
  'top -bn',
  'df',
  'du',
  'free',
  'uptime',
  'uname',
  'ss',
  'netstat',
  'journalctl',
  'systemctl status',
  'docker ps',
  'kubectl get',
  'kubectl describe',
  'kubectl logs'
]

const SHELL_WRITE_OPERATORS = /[>|&;`]|\$\(|rm\s|mv\s|chmod\s|chown\s|kill\s|reboot|shutdown/

export class ApprovalGate {
  private readonly calls = new Map<string, ApprovalCall>()
  private readonly temporaryHostGrants = new Map<string, Map<string, number>>()
  private readonly temporaryLocalDirGrants = new Map<string, Map<string, number>>()
  private readonly temporaryLocalFileGrants = new Map<string, Map<string, number>>()

  private grantToStore(
    store: Map<string, Map<string, number>>,
    threadId: string,
    resources: readonly string[],
    expiresAt: number
  ): void {
    let grants = store.get(threadId)
    if (!grants) {
      grants = new Map()
      store.set(threadId, grants)
    }
    for (const resourceId of resources) {
      const normalized = resourceId.trim()
      if (normalized) grants.set(normalized, expiresAt)
    }
  }

  grantTemporaryResources(
    threadId: string,
    resources: {
      hostIds?: readonly string[]
      localDirs?: readonly string[]
      localFiles?: readonly string[]
    },
    ttlMs: number
  ): number {
    const expiresAt = Date.now() + Math.max(1_000, ttlMs)
    this.grantToStore(this.temporaryHostGrants, threadId, resources.hostIds ?? [], expiresAt)
    this.grantToStore(
      this.temporaryLocalDirGrants,
      threadId,
      resources.localDirs ?? [],
      expiresAt
    )
    this.grantToStore(
      this.temporaryLocalFileGrants,
      threadId,
      resources.localFiles ?? [],
      expiresAt
    )
    return expiresAt
  }

  private activeGrants(
    store: Map<string, Map<string, number>>,
    threadId: string
  ): Map<string, number> {
    const grants = store.get(threadId)
    if (!grants) return new Map()
    const now = Date.now()
    for (const [resourceId, expiresAt] of grants) {
      if (expiresAt <= now) grants.delete(resourceId)
    }
    if (grants.size === 0) store.delete(threadId)
    return grants
  }

  getTemporarilyAuthorizedHostIds(threadId: string): string[] {
    return Array.from(this.activeGrants(this.temporaryHostGrants, threadId).keys())
  }

  isHostTemporarilyAuthorized(threadId: string, hostId: string): boolean {
    return this.activeGrants(this.temporaryHostGrants, threadId).has(hostId)
  }

  getTemporarilyAuthorizedLocalDirs(threadId: string): string[] {
    return Array.from(this.activeGrants(this.temporaryLocalDirGrants, threadId).keys())
  }

  getTemporarilyAuthorizedLocalFiles(threadId: string): string[] {
    return Array.from(this.activeGrants(this.temporaryLocalFileGrants, threadId).keys())
  }

  listTemporaryGrants(threadId: string): SessionResourceAuthorization[] {
    const result: SessionResourceAuthorization[] = []
    for (const [resourceId, expiresAt] of this.activeGrants(
      this.temporaryHostGrants,
      threadId
    )) {
      result.push({
        threadId,
        kind: 'host',
        resourceId,
        source: 'temporary',
        expiresAt
      })
    }
    for (const [resourceId, expiresAt] of this.activeGrants(
      this.temporaryLocalDirGrants,
      threadId
    )) {
      result.push({
        threadId,
        kind: 'directory',
        resourceId,
        source: 'temporary',
        expiresAt
      })
    }
    for (const [resourceId, expiresAt] of this.activeGrants(
      this.temporaryLocalFileGrants,
      threadId
    )) {
      result.push({
        threadId,
        kind: 'file',
        resourceId,
        source: 'temporary',
        expiresAt
      })
    }
    return result
  }

  clearThread(threadId: string): void {
    this.clearCalls(call => call.threadId === threadId)
    this.temporaryHostGrants.delete(threadId)
    this.temporaryLocalDirGrants.delete(threadId)
    this.temporaryLocalFileGrants.delete(threadId)
  }

  finishRun(scope: ApprovalScope): void {
    this.clearCalls(call => sameMessage(call, scope) && call.runId === scope.runId)
  }

  private clearCalls(matches: (call: ApprovalCall) => boolean): void {
    for (const [key, call] of this.calls) {
      if (!matches(call)) continue
      this.calls.delete(key)
      call.pending?.resolve({ decision: 'rejected' })
    }
  }

  markActive(toolCallId: string, { threadId, messageId, runId }: ApprovalScope): boolean {
    const key = callKey(toolCallId, { threadId, messageId })
    if (this.calls.has(key)) return false
    this.calls.set(key, { threadId, messageId, runId, active: true })
    return true
  }

  markInactive(toolCallId: string, scope: ApprovalScope): void {
    const key = callKey(toolCallId, scope)
    const call = this.calls.get(key)
    if (!call || call.runId !== scope.runId) return
    call.active = false
    if (!call.decision && !call.pending) this.calls.delete(key)
  }

  isActive(toolCallId: string, scope: ApprovalScope): boolean {
    const call = this.calls.get(callKey(toolCallId, scope))
    return Boolean(call?.pending || call?.active)
  }

  classifyCommand(command: string): 'readonly' | 'mutation' {
    const trimmed = command.trim()
    if (!trimmed || SHELL_WRITE_OPERATORS.test(trimmed)) {
      return 'mutation'
    }
    const isReadOnly = READONLY_PREFIXES.some(
      (prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `)
    )
    return isReadOnly ? 'readonly' : 'mutation'
  }

  getCachedDecision(toolCallId: string, scope: ApprovalScope): ApprovalOutcome['decision'] | undefined {
    return this.calls.get(callKey(toolCallId, scope))?.decision
  }

  waitForDecision(
    context: ApprovalRequestContext,
    abortSignal?: AbortSignal
  ): Promise<ApprovalOutcome> {
    const { threadId, messageId, runId, toolCallId } = context
    const key = callKey(toolCallId, context)
    const call = this.calls.get(key) ?? { threadId, messageId, runId, active: false }
    // A previous decision is only a receipt for the UI, never authorization for a new action.
    if (abortSignal?.aborted || call.decision || call.pending || call.runId !== runId) {
      return Promise.resolve({ decision: 'rejected' })
    }
    this.calls.set(key, call)
    return new Promise(resolve => {
      const abort = () => this.settle(call, { decision: 'rejected' })
      call.pending = {
        context,
        resolve: outcome => {
          abortSignal?.removeEventListener('abort', abort)
          resolve(outcome)
        }
      }
      abortSignal?.addEventListener('abort', abort, { once: true })
    })
  }

  private settle(call: ApprovalCall, outcome: ApprovalOutcome): ApprovalRequestContext | null {
    const pending = call.pending
    if (!pending) return null
    call.pending = undefined
    call.decision = outcome.decision
    pending.resolve(outcome)
    return pending.context
  }

  decide(
    toolCallId: string,
    decision: ApprovalOutcome['decision'],
    scope: ApprovalScope,
    rejectionReason?: string
  ): ApprovalRequestContext | null {
    if (!scope?.threadId || !scope.messageId) return null
    const call = this.calls.get(callKey(toolCallId, scope))
    if (!call) return null
    return this.settle(call, decision === 'approved' ? { decision } : { decision, rejectionReason })
  }

  approvePending(scope: ApprovalScope): number {
    let approved = 0
    for (const call of this.calls.values()) {
      if (!call.pending || call.pending.context.forceApproval || !sameMessage(call, scope)) continue
      this.settle(call, { decision: 'approved' })
      approved += 1
    }
    return approved
  }

  rejectAllPending(): void {
    this.clearCalls(() => true)
  }
}
