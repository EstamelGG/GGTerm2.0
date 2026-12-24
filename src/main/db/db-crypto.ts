import { translate } from '@shared/i18n'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import * as electron from 'electron'

const STRING_PREFIX = 'enc:v1:'
const BLOB_MAGIC = Buffer.from('GGTERM2ENC1', 'ascii')
const IV_LENGTH = 12
const TAG_LENGTH = 16
const KEY_LENGTH = 32
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

interface SafeStorageLike {
  isEncryptionAvailable: () => boolean
  encryptString: (plainText: string) => Buffer
  decryptString: (encrypted: Buffer) => string
}

function getSafeStorage(): SafeStorageLike | null {
  try {
    const candidate = (electron as { safeStorage?: Partial<SafeStorageLike> }).safeStorage
    if (
      candidate &&
      typeof candidate.isEncryptionAvailable === 'function' &&
      typeof candidate.encryptString === 'function' &&
      typeof candidate.decryptString === 'function'
    ) {
      return candidate as SafeStorageLike
    }
  } catch {
    // Fall back to the local key file when Electron safeStorage is unavailable.
  }
  return null
}

function normalizeKey(raw: Buffer): Buffer {
  if (raw.length !== KEY_LENGTH) {
    throw new Error(translate("数据库加密密钥格式无效"))
  }
  return raw
}

export function getDatabaseKeyFilePath(dbPath: string): string {
  return `${dbPath}.key`
}

export function resolveDatabaseEncryptionKey(
  dbPath: string,
  explicitKey?: Uint8Array
): Buffer {
  if (explicitKey) {
    return normalizeKey(Buffer.from(explicitKey))
  }
  if (!dbPath || dbPath === ':memory:') {
    return randomBytes(KEY_LENGTH)
  }

  const keyPath = getDatabaseKeyFilePath(dbPath)
  if (existsSync(keyPath)) {
    const stored = readFileSync(keyPath, 'utf8').trim()
    if (stored.startsWith('safe:')) {
      const safeStorage = getSafeStorage()
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
        throw new Error(translate("系统安全存储不可用，无法解密本地数据库密钥"))
      }
      const encrypted = Buffer.from(stored.slice('safe:'.length), 'base64')
      let decoded = ''
      try {
        decoded = safeStorage.decryptString(encrypted)
      } catch {
        throw new Error(translate("本地数据库密钥解密失败，可能是系统用户或设备已变更"))
      }
      return normalizeKey(Buffer.from(decoded, 'base64'))
    }
    if (stored.startsWith('plain:')) {
      return normalizeKey(Buffer.from(stored.slice('plain:'.length), 'base64'))
    }
    if (stored && BASE64_PATTERN.test(stored)) {
      return normalizeKey(Buffer.from(stored, 'base64'))
    }
    throw new Error(translate("本地数据库密钥文件格式无效"))
  }

  const key = randomBytes(KEY_LENGTH)
  const encodedKey = key.toString('base64')
  let serialized = `plain:${encodedKey}`
  const safeStorage = getSafeStorage()
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    try {
      const protectedKey = safeStorage.encryptString(encodedKey)
      serialized = `safe:${protectedKey.toString('base64')}`
    } catch {
      serialized = `plain:${encodedKey}`
    }
  }
  mkdirSync(dirname(keyPath), { recursive: true })
  writeFileSync(keyPath, serialized, { encoding: 'utf8', mode: 0o600 })
  return key
}

export class DbFieldCipher {
  private readonly key: Buffer

  constructor(key: Uint8Array) {
    this.key = normalizeKey(Buffer.from(key))
  }

  isEncryptedString(value: string): boolean {
    if (!value.startsWith(STRING_PREFIX)) return false
    const body = value.slice(STRING_PREFIX.length)
    if (!body || !BASE64_PATTERN.test(body)) return false
    const payload = Buffer.from(body, 'base64')
    return payload.length >= IV_LENGTH + TAG_LENGTH
  }

  isEncryptedBuffer(value: Uint8Array): boolean {
    if (value.byteLength < BLOB_MAGIC.length + IV_LENGTH + TAG_LENGTH) return false
    return Buffer.from(value.subarray(0, BLOB_MAGIC.length)).equals(BLOB_MAGIC)
  }

  encryptString(value: string, context: string): string {
    const sealed = this.seal(Buffer.from(value, 'utf8'), context)
    return `${STRING_PREFIX}${sealed.toString('base64')}`
  }

  decryptString(value: string, context: string): string {
    if (!value.startsWith(STRING_PREFIX)) return value
    const body = value.slice(STRING_PREFIX.length)
    if (!body || !BASE64_PATTERN.test(body)) return value
    const payload = Buffer.from(body, 'base64')
    if (payload.length < IV_LENGTH + TAG_LENGTH) return value
    try {
      return this.open(payload, context).toString('utf8')
    } catch {
      throw new Error(translate("数据库内容解密失败：密钥不匹配或数据已损坏"))
    }
  }

  encryptBuffer(value: Uint8Array, context: string): Buffer {
    const sealed = this.seal(Buffer.from(value), context)
    return Buffer.concat([BLOB_MAGIC, sealed])
  }

  decryptBuffer(value: Uint8Array, context: string): Buffer {
    const buffer = Buffer.from(value)
    if (!this.isEncryptedBuffer(buffer)) return buffer
    try {
      return this.open(buffer.subarray(BLOB_MAGIC.length), context)
    } catch {
      throw new Error(translate("数据库内容解密失败：密钥不匹配或数据已损坏"))
    }
  }

  private seal(plaintext: Buffer, context: string): Buffer {
    const iv = randomBytes(IV_LENGTH)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(context, 'utf8'))
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
  }

  private open(payload: Buffer, context: string): Buffer {
    const iv = payload.subarray(0, IV_LENGTH)
    const tag = payload.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH)
    const ciphertext = payload.subarray(IV_LENGTH + TAG_LENGTH)
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv)
    decipher.setAAD(Buffer.from(context, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  }
}
