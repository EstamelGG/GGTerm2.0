import { randomUUID } from 'node:crypto'
import type { SecretResponseInput, SecretResponseResult } from '@shared/ipc'
import { InteractionGate, type InteractionRequest } from './interaction-gate'

export type SecretPurpose = 'ssh_password' | 'generic'

export interface SecretRequestContext extends InteractionRequest {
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

export class SecretGate extends InteractionGate<
  SecretRequestContext,
  SecretOutcome,
  SecretResponseResult
> {
  private readonly secrets = new Map<string, StoredSecret>()

  constructor() {
    super({
      expired: '该密码请求已失效，请等待 Agent 重新发起。',
      wrongScope: '该密码请求不属于当前会话。'
    })
  }

  respond(input: SecretResponseInput): SecretResponseResult {
    this.pruneExpired()
    return this.settle(input, context => {
      if (input.cancelled) {
        return {
          outcome: { outcome: 'cancelled' },
          receipt: { accepted: true, status: 'cancelled' }
        }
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
        ...(context.hostId ? { hostId: context.hostId } : {}),
        ...(context.username ? { username: context.username } : {}),
        expiresAt
      })

      return {
        outcome: { outcome: 'provided', secretId, expiresAt },
        receipt: { accepted: true, status: 'provided' }
      }
    })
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

  override clearThread(threadId: string): void {
    super.clearThread(threadId)
    this.clearThreadSecrets(threadId)
  }

  clearThreadSecrets(threadId: string): void {
    for (const [secretId, secret] of this.secrets) {
      if (secret.threadId === threadId) this.secrets.delete(secretId)
    }
  }

  override dispose(): void {
    super.dispose()
    this.secrets.clear()
  }

  private pruneExpired(): void {
    const now = Date.now()
    for (const [secretId, secret] of this.secrets) {
      if (secret.expiresAt <= now) this.secrets.delete(secretId)
    }
  }
}
