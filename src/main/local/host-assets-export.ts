import { translate } from '@shared/i18n'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  type ScryptOptions
} from 'node:crypto'
import type { HostFolder, HostRecord, ProjectRecord } from '@shared/types'

export const HOST_ASSETS_EXPORT_FORMAT = 'ggterm-host-assets'
export const HOST_ASSETS_EXPORT_VERSION = 1

const SCRYPT_OPTIONS: ScryptOptions = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024
}

export interface HostAssetsExportPayload {
  formatVersion: number
  exportedAt: string
  appVersion: string
  folders: HostFolder[]
  hosts: HostRecord[]
  projects: ProjectRecord[]
}

export interface EncryptedHostAssetsFile {
  format: typeof HOST_ASSETS_EXPORT_FORMAT
  version: typeof HOST_ASSETS_EXPORT_VERSION
  algorithm: 'aes-256-gcm'
  kdf: {
    name: 'scrypt'
    N: number
    r: number
    p: number
    salt: string
  }
  iv: string
  authTag: string
  ciphertext: string
}

function deriveKey(password: string, salt: Buffer, options: ScryptOptions): Buffer {
  return scryptSync(Buffer.from(password, 'utf8'), salt, 32, options)
}

function buildAad(
  version: number,
  kdf: { name: string; N: number; r: number; p: number; salt: string }
): Buffer {
  return Buffer.from(
    JSON.stringify({
      format: HOST_ASSETS_EXPORT_FORMAT,
      version,
      algorithm: 'aes-256-gcm',
      kdf
    }),
    'utf8'
  )
}

export function createEncryptedHostAssetsFile(
  payload: HostAssetsExportPayload,
  password: string
): EncryptedHostAssetsFile {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const kdf = {
    name: 'scrypt' as const,
    N: SCRYPT_OPTIONS.N ?? 32768,
    r: SCRYPT_OPTIONS.r ?? 8,
    p: SCRYPT_OPTIONS.p ?? 1,
    salt: salt.toString('base64')
  }
  const key = deriveKey(password, salt, SCRYPT_OPTIONS)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(buildAad(HOST_ASSETS_EXPORT_VERSION, kdf))
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return {
    format: HOST_ASSETS_EXPORT_FORMAT,
    version: HOST_ASSETS_EXPORT_VERSION,
    algorithm: 'aes-256-gcm',
    kdf,
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  }
}

export function decryptHostAssetsFile(
  file: EncryptedHostAssetsFile,
  password: string
): HostAssetsExportPayload {
  if (file.format !== HOST_ASSETS_EXPORT_FORMAT) {
    throw new Error(translate("不支持的资产文件格式"))
  }
  if (file.version !== HOST_ASSETS_EXPORT_VERSION) {
    throw new Error(translate("不支持的资产文件版本：{0}", { 0: String(file.version) }))
  }
  if (file.algorithm !== 'aes-256-gcm' || file.kdf?.name !== 'scrypt') {
    throw new Error(translate("不支持的加密算法"))
  }
  const salt = Buffer.from(file.kdf.salt, 'base64')
  const iv = Buffer.from(file.iv, 'base64')
  const authTag = Buffer.from(file.authTag, 'base64')
  const key = deriveKey(password, salt, {
    N: file.kdf.N,
    r: file.kdf.r,
    p: file.kdf.p,
    maxmem: 128 * 1024 * 1024
  })
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(buildAad(file.version, file.kdf))
  decipher.setAuthTag(authTag)
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(file.ciphertext, 'base64')),
    decipher.final()
  ])
  return JSON.parse(plaintext.toString('utf8')) as HostAssetsExportPayload
}
