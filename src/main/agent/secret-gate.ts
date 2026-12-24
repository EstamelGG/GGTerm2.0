import { randomUUID } from 'node:crypto'
import type { SecretResponseInput, SecretResponseResult } from '@shared/ipc'

export type SecretPurpose = 'ssh_password' | 'generic'

export interface SecretRequestContext {
  threadId: string
  messageId: string
  toolCallId: string
  title?: string
  question: string
  purpose?: SecretPurpose
  hostId?: string
  hostAlias?: string
  username?: string
}

export type SecretOutcome =
  | {
      outcome: 'provided'
      secretId: string
      expiresAt: number
    }
  | { outcome: 'cancelled' }

interface PendingSecret {
  context: SecretRequestContext
  resolve: (outcome: SecretOutcome) => void
  cleanup: () => void
}

interface StoredSecret {
  id: string
  value: string
  threadId: string
  messageId: string
  toolCallId: string
  hostId?: string
  username?: string
  expiresAt: number
}

interface CompletedSecretRequest {
  threadId: string
  messageId: string
  result: SecretResponseResult
}

export type ResolvedSecretForUse =
  | {
      ok: true
      secretId: string
      hostId: string
      username?: string
      password: string
      expiresAt: number
    }
  | { ok: false; error: string }

const SECRET_TTL_MS = 5 * 60_000
const MAX_SECRET_CHARS = 4_096

export class SecretGate {
  private readonly pending = new Map<string, PendingSecret>()
  private readonly completed = new Map<string, CompletedSecretRequest>()
  private readonly secrets = new Map<string, StoredSecret>()

  waitForResponse(
    context: SecretRequestContext,
    abortSignal?: AbortSignal
  ): Promise<SecretOutcome> {
    if (abortSignal?.aborted) {
      return Promise.resolve({ outcome: 'cancelled' })
    }

    return new Promise((resolve) => {
      let abortHandler: (() => void) | undefined
      const cleanup = () => {
        if (abortSignal && abortHandler) {
          abortSignal.removeEventListener('abort', abortHandler)
        }
      }

      const pending: PendingSecret = {
        context,
        resolve: (outcome) => {
          cleanup()
          resolve(outcome)
        },
        cleanup
      }

      if (abortSignal) {
        abortHandler = () => {
          const current = this.pending.get(context.toolCallId)
          if (!current) return
          this.pending.delete(context.toolCallId)
          current.resolve({ outcome: 'cancelled' })
        }
        abortSignal.addEventListener('abort', abortHandler, { once: true })
      }

      this.pending.set(context.toolCallId, pending)
    })
  }

  respond(input: SecretResponseInput): SecretResponseResult {
    this.pruneExpired()
    const pending = this.pending.get(input.toolCallId)
    if (!pending) {
      const completed = this.completed.get(input.toolCallId)
      if (
        completed &&
        completed.threadId === input.threadId &&
        completed.messageId === input.messageId
      ) {
        return { ...completed.result, accepted: true }
      }
      return {
        accepted: false,
        error: '该密码请求已失效，请等待 Agent 重新发起。'
      }
    }

    if (
      pending.context.threadId !== input.threadId ||
      pending.context.messageId !== input.messageId
    ) {
      return { accepted: false, error: '该密码请求不属于当前会话。' }
    }

    if (input.cancelled) {
      this.pending.delete(input.toolCallId)
      const result: SecretResponseResult = { accepted: true, status: 'cancelled' }
      this.completed.set(input.toolCallId, {
        threadId: input.threadId,
        messageId: input.messageId,
        result
      })
      pending.resolve({ outcome: 'cancelled' })
      return result
    }

    const value = typeof input.value === 'string' ? input.value : ''
    if (value.length === 0) {
      return { accepted: false, error: '请输入密码。' }
    }
    if (value.length > MAX_SECRET_CHARS) {
      return {
        accepted: false,
        error: `密码长度不能超过 ${MAX_SECRET_CHARS} 个字符。`
      }
    }

    const secretId = `secret-${randomUUID().slice(0, 8)}`
    const expiresAt = Date.now() + SECRET_TTL_MS
    this.secrets.set(secretId, {
      id: secretId,
      value,
      threadId: input.threadId,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      ...(pending.context.hostId ? { hostId: pending.context.hostId } : {}),
      ...(pending.context.username ? { username: pending.context.username } : {}),
      expiresAt
    })

    this.pending.delete(input.toolCallId)
    const result: SecretResponseResult = { accepted: true, status: 'provided' }
    this.completed.set(input.toolCallId, {
      threadId: input.threadId,
      messageId: input.messageId,
      result
    })
    pending.resolve({ outcome: 'provided', secretId, expiresAt })
    return result
  }

  resolveForUse(
    secretId: string,
    options: {
      threadId: string
      defaultHostId?: string
      allowedHostIds?: readonly string[]
    }
  ): ResolvedSecretForUse {
    this.pruneExpired()
    const secret = this.secrets.get(secretId.trim())
    if (!secret) {
      return { ok: false, error: '密码凭据不存在或已过期，请重新请求输入。' }
    }
    if (secret.threadId !== options.threadId) {
      return { ok: false, error: '该密码凭据不属于当前会话。' }
    }
    if (secret.hostId) {
      if (
        options.allowedHostIds &&
        options.allowedHostIds.length > 0 &&
        !options.allowedHostIds.includes(secret.hostId)
      ) {
        return { ok: false, error: '该密码凭据不适用于当前连接目标。' }
      }
    } else {
      if (!options.defaultHostId) {
        return { ok: false, error: '该密码凭据尚未绑定主机。' }
      }
      secret.hostId = options.defaultHostId
    }
    return {
      ok: true,
      secretId: secret.id,
      hostId: secret.hostId,
      ...(secret.username ? { username: secret.username } : {}),
      password: secret.value,
      expiresAt: secret.expiresAt
    }
  }

  resolveForLocalSession(
    secretId: string,
    options: { threadId: string }
  ): { ok: true; password: string; expiresAt: number } | { ok: false; error: string } {
    this.pruneExpired()
    const secret = this.secrets.get(secretId.trim())
    if (!secret) {
      return { ok: false, error: '密码凭据不存在或已过期，请重新请求输入。' }
    }
    if (secret.threadId !== options.threadId) {
      return { ok: false, error: '该密码凭据不属于当前会话。' }
    }
    if (secret.hostId) {
      return { ok: false, error: '该密码凭据已绑定远程主机，不能用于本地命令会话。' }
    }
    return { ok: true, password: secret.value, expiresAt: secret.expiresAt }
  }

  isActive(toolCallId: string): boolean {
    return this.pending.has(toolCallId)
  }

  clearThread(threadId: string): void {
    for (const [toolCallId, pending] of this.pending) {
      if (pending.context.threadId !== threadId) continue
      this.pending.delete(toolCallId)
      pending.resolve({ outcome: 'cancelled' })
    }
    for (const [toolCallId, completed] of this.completed) {
      if (completed.threadId === threadId) this.completed.delete(toolCallId)
    }
    for (const [secretId, secret] of this.secrets) {
      if (secret.threadId === threadId) this.secrets.delete(secretId)
    }
  }

  clearThreadSecrets(threadId: string): void {
    for (const [secretId, secret] of this.secrets) {
      if (secret.threadId === threadId) this.secrets.delete(secretId)
    }
  }

  rejectAllPending(): void {
    for (const [toolCallId, pending] of this.pending) {
      this.pending.delete(toolCallId)
      pending.resolve({ outcome: 'cancelled' })
    }
  }

  dispose(): void {
    this.rejectAllPending()
    this.completed.clear()
    this.secrets.clear()
  }

  private pruneExpired(): void {
    const now = Date.now()
    for (const [secretId, secret] of this.secrets) {
      if (secret.expiresAt <= now) this.secrets.delete(secretId)
    }
  }
}
