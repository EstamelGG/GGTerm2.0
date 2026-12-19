import type { SessionResourceAuthorization } from '@shared/types'

export interface ApprovalRequestContext {
  threadId: string
  messageId: string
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
  cleanup: () => void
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

/**
 * Classifies commands and caches user approval outcomes per toolCallId
 * so multi-step agent retries never re-prompt for an already decided action.
 */
export class ApprovalGate {
  private readonly decisionCache = new Map<string, 'approved' | 'rejected'>()
  private readonly pending = new Map<string, PendingApproval>()
  private readonly activeCalls = new Set<string>()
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
    this.temporaryHostGrants.delete(threadId)
    this.temporaryLocalDirGrants.delete(threadId)
    this.temporaryLocalFileGrants.delete(threadId)
  }

  markActive(toolCallId: string): void {
    this.activeCalls.add(toolCallId)
  }

  markInactive(toolCallId: string): void {
    this.activeCalls.delete(toolCallId)
  }

  isActive(toolCallId: string): boolean {
    return this.pending.has(toolCallId) || this.activeCalls.has(toolCallId)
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

  recordDecision(toolCallId: string, decision: 'approved' | 'rejected'): void {
    this.decisionCache.set(toolCallId, decision)
  }

  getCachedDecision(toolCallId: string): 'approved' | 'rejected' | undefined {
    return this.decisionCache.get(toolCallId)
  }

  waitForDecision(
    context: ApprovalRequestContext,
    abortSignal?: AbortSignal
  ): Promise<ApprovalOutcome> {
    const cached = this.decisionCache.get(context.toolCallId)
    if (cached) return Promise.resolve({ decision: cached })
    if (abortSignal?.aborted) {
      this.recordDecision(context.toolCallId, 'rejected')
      return Promise.resolve({ decision: 'rejected' })
    }

    return new Promise((resolve) => {
      let abortHandler: (() => void) | undefined
      const cleanup = () => {
        if (abortSignal && abortHandler) {
          abortSignal.removeEventListener('abort', abortHandler)
        }
      }

      const pending: PendingApproval = {
        context,
        resolve: (decision) => {
          cleanup()
          resolve(decision)
        },
        cleanup
      }

      if (abortSignal) {
        abortHandler = () => {
          if (!this.pending.has(context.toolCallId)) return
          this.pending.delete(context.toolCallId)
          this.recordDecision(context.toolCallId, 'rejected')
          pending.resolve({ decision: 'rejected' })
        }
        abortSignal.addEventListener('abort', abortHandler, { once: true })
      }

      this.pending.set(context.toolCallId, pending)
    })
  }

  decide(
    toolCallId: string,
    decision: 'approved' | 'rejected',
    scope?: { threadId?: string; messageId?: string },
    rejectionReason?: string
  ): ApprovalRequestContext | null {
    const pending = this.pending.get(toolCallId)
    if (!pending) return null
    if (scope?.threadId && pending.context.threadId !== scope.threadId) return null
    if (scope?.messageId && pending.context.messageId !== scope.messageId) return null

    this.pending.delete(toolCallId)
    this.recordDecision(toolCallId, decision)
    pending.resolve(decision === 'approved' ? { decision } : { decision, rejectionReason })
    return pending.context
  }

  approvePending(): number {
    let approved = 0
    for (const [toolCallId, pending] of this.pending) {
      if (pending.context.forceApproval) continue
      this.pending.delete(toolCallId)
      this.recordDecision(toolCallId, 'approved')
      pending.resolve({ decision: 'approved' })
      approved += 1
    }
    return approved
  }

  rejectAllPending(): void {
    for (const [toolCallId, pending] of this.pending) {
      this.pending.delete(toolCallId)
      this.recordDecision(toolCallId, 'rejected')
      pending.resolve({ decision: 'rejected' })
    }
  }
}
