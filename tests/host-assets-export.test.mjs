import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const {
  HOST_ASSETS_EXPORT_FORMAT,
  HOST_ASSETS_EXPORT_VERSION,
  createEncryptedHostAssetsFile,
  decryptHostAssetsFile
} = await loader.load('/src/main/local/host-assets-export.ts')

const PAYLOAD = {
  formatVersion: HOST_ASSETS_EXPORT_VERSION,
  exportedAt: '2026-12-21T10:00:00.000Z',
  appVersion: '2.0.0',
  folders: [{ id: 'folder-1', name: '生产', parentId: null, createdAt: 1, updatedAt: 2 }],
  hosts: [
    {
      id: 'host-1',
      alias: 'prod-01',
      hostname: '10.0.0.1',
      port: 22,
      username: 'root',
      folderId: 'folder-1',
      authMethod: 'password',
      accounts: [
        {
          id: 'acc-1',
          username: 'root',
          authMethod: 'password',
          password: 'super-secret-password',
          isDefault: true
        }
      ],
      isPinned: true,
      activeSubAgentCount: 0,
      lastUsedAt: 3,
      createdAt: 1,
      updatedAt: 3
    }
  ],
  projects: [
    {
      id: 'proj-1',
      name: '核心业务',
      localDirs: [],
      localFiles: [],
      hostIds: ['host-1'],
      isPinned: false,
      activeSubAgentCount: 0,
      createdAt: 1,
      updatedAt: 2
    }
  ]
}

test('encrypted host asset export round-trips with an arbitrary user password', () => {
  for (const password of ['a', '中文密码-🔐-任意长度字符串', 'x'.repeat(512)]) {
    const file = createEncryptedHostAssetsFile(PAYLOAD, password)
    assert.equal(file.format, HOST_ASSETS_EXPORT_FORMAT)
    assert.equal(file.version, HOST_ASSETS_EXPORT_VERSION)
    assert.equal(file.algorithm, 'aes-256-gcm')
    assert.equal(file.kdf.name, 'scrypt')
    assert.equal(file.kdf.N, 32768)
    assert.equal(file.kdf.r, 8)
    assert.equal(file.kdf.p, 1)
    assert.ok(file.iv.length > 0)
    assert.ok(file.authTag.length > 0)
    assert.ok(file.ciphertext.length > 0)

    const serialized = JSON.stringify(file)
    assert.ok(!serialized.includes('super-secret-password'))
    assert.ok(!serialized.includes('10.0.0.1'))
    assert.ok(!serialized.includes('prod-01'))

    assert.deepEqual(decryptHostAssetsFile(file, password), PAYLOAD)
  }
})

test('decrypting with wrong password or tampered ciphertext fails', () => {
  const file = createEncryptedHostAssetsFile(PAYLOAD, 'correct-password')
  assert.throws(() => decryptHostAssetsFile(file, 'wrong-password'))
  const tampered = {
    ...file,
    ciphertext: `${file.ciphertext.slice(0, -4)}AAAA`
  }
  assert.throws(() => decryptHostAssetsFile(tampered, 'correct-password'))
  assert.throws(() =>
    decryptHostAssetsFile({ ...file, format: 'unknown' }, 'correct-password')
  )
})
