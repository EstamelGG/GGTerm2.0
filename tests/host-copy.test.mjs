import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const baseHost = {
  id: 'host-prod',
  alias: 'prod',
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  folderId: null,
  authMethod: 'password',
  isPinned: false,
  activeSubAgentCount: 0,
  lastUsedAt: 1,
  createdAt: 1,
  updatedAt: 1
}

function makeSourceHost() {
  return {
    ...baseHost,
    alias: 'prod',
    folderId: 'folder-core',
    notes: '核心生产主机',
    isPinned: true,
    defaultConnectionMode: 'jump',
    addresses: [
      {
        id: 'old-addr-public',
        label: '公网',
        hostname: '203.0.113.10',
        port: 22,
        isDefault: false
      },
      {
        id: 'old-addr-private',
        label: '内网',
        hostname: '10.0.0.10',
        port: 2222,
        isDefault: true
      }
    ],
    accounts: [
      {
        id: 'old-acc-root',
        label: '运维',
        username: 'root',
        authMethod: 'password',
        password: 'super-secret-password',
        isDefault: true
      },
      {
        id: 'old-acc-deploy',
        label: '部署',
        username: 'deploy',
        authMethod: 'key',
        privateKeyPath: '/keys/deploy',
        privateKey: '-----BEGIN PRIVATE KEY-----\nline-2\n-----END PRIVATE KEY-----',
        isDefault: false
      }
    ],
    jumpChains: [
      {
        id: 'old-chain-main',
        name: '主链路',
        addressId: 'old-addr-private',
        hopHostIds: ['host-bastion', 'missing-hop'],
        isDefault: true
      }
    ]
  }
}

test('duplicating a host creates independent IDs while preserving connection details', async (t) => {
  const load = await loadModules(t)
  const { createHostDuplicateInput } = await load('/src/shared/host-copy.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')

  const source = makeSourceHost()
  const existing = [
    source,
    {
      ...baseHost,
      id: 'host-existing-copy',
      alias: 'prod(1)'
    }
  ]
  let sequence = 0
  const input = createHostDuplicateInput(
    source,
    existing,
    (prefix) => `${prefix}-new-${++sequence}`
  )

  assert.equal(input.alias, 'prod(2)')
  assert.equal(input.folderId, 'folder-core')
  assert.equal(input.notes, '核心生产主机')
  assert.equal(input.defaultConnectionMode, 'jump')
  assert.equal(input.accounts[0].password, 'super-secret-password')
  assert.equal(input.accounts[1].privateKey, source.accounts[1].privateKey)
  assert.equal(input.accounts[1].privateKeyPath, '/keys/deploy')

  const newAddressIds = input.addresses.map((address) => address.id)
  const newAccountIds = input.accounts.map((account) => account.id)
  assert.equal(new Set(newAddressIds).size, source.addresses.length)
  assert.equal(new Set(newAccountIds).size, source.accounts.length)
  for (const address of input.addresses) {
    assert.ok(!source.addresses.some((item) => item.id === address.id))
  }
  for (const account of input.accounts) {
    assert.ok(!source.accounts.some((item) => item.id === account.id))
  }
  assert.equal(input.addresses[0].isDefault, false)
  assert.equal(input.addresses[1].isDefault, true)
  assert.equal(input.accounts[0].isDefault, true)
  assert.equal(input.accounts[1].isDefault, false)

  assert.equal(input.jumpChains.length, 1)
  assert.notEqual(input.jumpChains[0].id, source.jumpChains[0].id)
  assert.equal(input.jumpChains[0].addressId, input.addresses[1].id)
  assert.deepEqual(input.jumpChains[0].hopHostIds, ['host-bastion', 'missing-hop'])

  const created = createHostRecord('host-duplicated', input)
  assert.equal(created.id, 'host-duplicated')
  assert.equal(created.alias, 'prod(2)')
  assert.equal(created.isPinned, false)
  assert.equal(created.accounts[0].password, 'super-secret-password')
})

test('clipboard text includes complete host details and guards credentials by default', async (t) => {
  const load = await loadModules(t)
  const { buildHostClipboardText } = await load('/src/shared/host-copy.ts')

  const host = makeSourceHost()
  const folders = [
    {
      id: 'folder-prod',
      name: '生产',
      parentId: null,
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'folder-core',
      name: '核心',
      parentId: 'folder-prod',
      createdAt: 1,
      updatedAt: 1
    }
  ]
  const allHosts = [
    host,
    { ...baseHost, id: 'host-bastion', alias: '堡垒 A' }
  ]

  const safeText = buildHostClipboardText(host, { folders, allHosts })
  assert.match(safeText, /^GGTerm2 主机资产/)
  assert.match(safeText, /名称：prod/)
  assert.match(safeText, /分组：生产 \/ 核心/)
  assert.match(safeText, /备注：核心生产主机/)
  assert.match(safeText, /置顶：是/)
  assert.match(safeText, /默认连接：跳板（主链路）/)
  assert.match(safeText, /1\. 公网\n   主机：203\.0\.113\.10\n   端口：22/)
  assert.match(safeText, /2\. 默认 · 内网\n   主机：10\.0\.0\.10\n   端口：2222/)
  assert.match(safeText, /用户名：root/)
  assert.match(safeText, /密码：（未复制）/)
  assert.match(safeText, /私钥路径：\/keys\/deploy/)
  assert.match(safeText, /私钥：（未复制）/)
  assert.match(safeText, /目标地址：内网 10\.0\.0\.10:2222/)
  assert.match(safeText, /跳板主机：堡垒 A → missing-hop/)
  assert.doesNotMatch(safeText, /super-secret-password/)
  assert.doesNotMatch(safeText, /BEGIN PRIVATE KEY/)

  const sensitiveText = buildHostClipboardText(host, {
    includeCredentials: true,
    folders,
    allHosts
  })
  assert.match(sensitiveText, /密码：super-secret-password/)
  assert.match(
    sensitiveText,
    /私钥：\n      -----BEGIN PRIVATE KEY-----\n      line-2\n      -----END PRIVATE KEY-----/
  )
})
