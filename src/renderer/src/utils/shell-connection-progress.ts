import { translate } from '@shared/i18n'
import type { ShellRemoteProgressEvent } from '@shared/ipc'
import type { SshFailureDetail, SshFailureCode } from '@shared/ssh-errors'

let nextShellConnectionAttemptSequence = 0

const NETWORK_RELATED_SSH_CODES = new Set<SshFailureCode>([
  'timeout',
  'network_unreachable',
  'connection_refused',
  'dns_failed'
])

export function isNetworkRelatedShellFailure(
  failure: Pick<SshFailureDetail, 'code' | 'retryable'> | null | undefined
): boolean {
  if (!failure) return false
  return failure.retryable || NETWORK_RELATED_SSH_CODES.has(failure.code)
}

export function createShellConnectionAttemptId(paneKey: string): string {
  nextShellConnectionAttemptSequence += 1
  return `${paneKey}:${Date.now().toString(36)}:${nextShellConnectionAttemptSequence.toString(36)}`
}

export class ShellConnectionProgressTracker {
  private activeAttempt: { attemptId: string; targetLabel: string } | null = null
  private readonly emitted = new Set<string>()

  start(attemptId: string, targetLabel: string): string | null {
    if (!attemptId) return null
    if (this.activeAttempt?.attemptId === attemptId) return null
    this.activeAttempt = { attemptId, targetLabel }
    this.emitted.clear()
    const key = `${attemptId}:start`
    if (this.emitted.has(key)) return null
    this.emitted.add(key)
    return translate("正在连接 {0}", { 0: targetLabel })
  }

  phase(event: ShellRemoteProgressEvent): string | null {
    if (!this.activeAttempt || event.attemptId !== this.activeAttempt.attemptId || !event.phase) return null
    const labels = {
      tcp: translate("正在建立 TCP 连接"),
      handshake: translate("TCP 已连接，正在进行 SSH 握手"),
      authentication: translate("正在进行 SSH 身份认证"),
      shell: translate("认证成功，正在启动终端")
    }
    const label = labels[event.phase]
    return event.hopAlias ? translate("跳板 {0} · {1}", { 0: event.hopAlias, 1: label }) : label
  }

  retry(event: ShellRemoteProgressEvent): string | null {
    const active = this.activeAttempt
    if (!active || active.attemptId !== event.attemptId) return null
    if (
      !Number.isInteger(event.attempt) ||
      !Number.isInteger(event.totalAttempts) ||
      event.attempt < 2 ||
      event.totalAttempts < event.attempt
    ) {
      return null
    }
    const key = `${event.attemptId}:retry:${event.attempt}`
    if (this.emitted.has(key)) return null
    this.emitted.add(key)
    return translate("正在重试连接 {0}（第 {1}/{2} 次尝试）", { 0: active.targetLabel, 1: event.attempt, 2: event.totalAttempts })
  }

  clear(attemptId: string): void {
    if (this.activeAttempt?.attemptId !== attemptId) return
    this.activeAttempt = null
    this.emitted.clear()
  }
}
