import { translate } from '@shared/i18n'
import { randomUUID } from 'node:crypto'
import {
  normalizeBrowserCredentialOrigin,
  validateBrowserCredentialInput,
  type BrowserCredential,
  type BrowserCredentialDeleteResult,
  type BrowserCredentialMutationResult
} from '@shared/browser-credentials'

const BROWSER_CREDENTIALS_KEY = 'browser_credentials_v1'

interface SecretStore {
  getSecret(key: string): string | null
  saveSecret(key: string, value: string | null): void
}

function sanitizeStoredCredentials(raw: string | null): BrowserCredential[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rows: BrowserCredential[] = []
    for (const item of parsed) {
      const validated = validateBrowserCredentialInput(item)
      if (!validated.ok) continue
      const record = item as Record<string, unknown>
      const createdAt =
        typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
          ? record.createdAt
          : 0
      const updatedAt =
        typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
          ? record.updatedAt
          : createdAt
      rows.push({
        id: validated.value.id ?? `browser-credential-${randomUUID()}`,
        origin: validated.value.origin,
        username: validated.value.username,
        password: validated.value.password,
        createdAt,
        updatedAt
      })
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

export class BrowserCredentialStore {
  constructor(
    private readonly secrets: SecretStore,
    private readonly now: () => number = () => Date.now(),
    private readonly createId: () => string = () => `browser-credential-${randomUUID()}`
  ) {}

  private load(): BrowserCredential[] {
    return sanitizeStoredCredentials(this.secrets.getSecret(BROWSER_CREDENTIALS_KEY))
  }

  private persist(credentials: BrowserCredential[]): void {
    this.secrets.saveSecret(BROWSER_CREDENTIALS_KEY, JSON.stringify(credentials))
  }

  list(origin?: string): BrowserCredential[] {
    const credentials = this.load()
    if (!origin) return credentials.map((credential) => ({ ...credential }))
    const normalizedOrigin = normalizeBrowserCredentialOrigin(origin)
    if (!normalizedOrigin) return []
    return credentials
      .filter((credential) => credential.origin === normalizedOrigin)
      .map((credential) => ({ ...credential }))
  }

  save(rawInput: unknown): BrowserCredentialMutationResult {
    const validated = validateBrowserCredentialInput(rawInput)
    if (!validated.ok) return { ok: false, error: validated.error }
    const input = validated.value
    const credentials = this.load()
    const byIdIndex = input.id
      ? credentials.findIndex((credential) => credential.id === input.id)
      : -1
    const duplicateIndex = credentials.findIndex(
      (credential) =>
        credential.origin === input.origin && credential.username === input.username
    )
    const existingIndex = byIdIndex >= 0 ? byIdIndex : duplicateIndex
    const conflictIndex =
      byIdIndex >= 0
        ? credentials.findIndex(
            (credential, index) =>
              index !== existingIndex &&
              credential.origin === input.origin &&
              credential.username === input.username
          )
        : -1
    if (conflictIndex >= 0) {
      return { ok: false, error: translate("该网站已保存此账号") }
    }
    const now = this.now()
    if (existingIndex >= 0) {
      const existing = credentials[existingIndex]!
      const updated: BrowserCredential = {
        ...existing,
        origin: input.origin,
        username: input.username,
        password: input.password,
        updatedAt: now
      }
      credentials.splice(existingIndex, 1)
      credentials.unshift(updated)
      this.persist(credentials)
      return { ok: true, credential: { ...updated }, updated: true }
    }
    const credential: BrowserCredential = {
      id: this.createId(),
      origin: input.origin,
      username: input.username,
      password: input.password,
      createdAt: now,
      updatedAt: now
    }
    credentials.unshift(credential)
    this.persist(credentials)
    return { ok: true, credential: { ...credential }, updated: false }
  }

  delete(rawId: unknown): BrowserCredentialDeleteResult {
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) return { ok: false, error: translate("账号 ID 无效") }
    const credentials = this.load()
    const next = credentials.filter((credential) => credential.id !== id)
    if (next.length === credentials.length) {
      return { ok: false, error: translate("账号不存在或已删除") }
    }
    this.persist(next)
    return { ok: true, deleted: true }
  }
}
