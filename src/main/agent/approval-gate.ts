import type { ApprovalPolicy } from '@shared/types'

export type GateDecision = 'allow' | 'require-confirmation' | 'deny'

export interface ApprovalRequestContext {
  threadId: string
  messageId: string
  toolCallId: string
  toolName?: string
  hostId: string
  hostAlias: string
  command: string
  reason: string
  category: 'readonly' | 'mutation'
}

interface PendingApproval {
  context: ApprovalRequestContext
  resolve: (decision: 'approved' | 'rejected') => void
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

  evaluate(toolCallId: string, command: string, policy: ApprovalPolicy): GateDecision {
    const cached = this.decisionCache.get(toolCallId)
    if (cached === 'approved') return 'allow'
    if (cached === 'rejected') return 'deny'

    if (policy === 'full-auto') return 'allow'
    if (policy === 'confirm-all') return 'require-confirmation'
    return this.classifyCommand(command) === 'readonly' ? 'allow' : 'require-confirmation'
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
  ): Promise<'approved' | 'rejected'> {
    const cached = this.decisionCache.get(context.toolCallId)
    if (cached) return Promise.resolve(cached)
    if (abortSignal?.aborted) {
      this.recordDecision(context.toolCallId, 'rejected')
      return Promise.resolve('rejected')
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
          pending.resolve('rejected')
        }
        abortSignal.addEventListener('abort', abortHandler, { once: true })
      }

      this.pending.set(context.toolCallId, pending)
    })
  }

  decide(
    toolCallId: string,
    decision: 'approved' | 'rejected',
    scope?: { threadId?: string; messageId?: string }
  ): ApprovalRequestContext | null {
    const pending = this.pending.get(toolCallId)
    if (!pending) return null
    if (scope?.threadId && pending.context.threadId !== scope.threadId) return null
    if (scope?.messageId && pending.context.messageId !== scope.messageId) return null

    this.pending.delete(toolCallId)
    this.recordDecision(toolCallId, decision)
    pending.resolve(decision)
    return pending.context
  }

  getPendingContext(toolCallId: string): ApprovalRequestContext | undefined {
    return this.pending.get(toolCallId)?.context
  }

  rejectAllPending(): void {
    for (const [toolCallId, pending] of this.pending) {
      this.pending.delete(toolCallId)
      this.recordDecision(toolCallId, 'rejected')
      pending.resolve('rejected')
    }
  }
}
