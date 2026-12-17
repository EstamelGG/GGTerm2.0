import type { ApprovalPolicy } from '@shared/types'

export type GateDecision = 'allow' | 'require-confirmation' | 'deny'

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
}
