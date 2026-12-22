import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

function makeHost(overrides = {}) {
  return {
    id: 'host-target',
    alias: 'Target',
    hostname: '10.0.0.2',
    port: 22,
    username: 'root',
    folderId: null,
    authMethod: 'password',
    accounts: [],
    addresses: [
      { id: 'addr-main', label: '内网', hostname: '10.0.0.2', port: 22, isDefault: true }
    ],
    jumpChains: [
      {
        id: 'chain-1',
        name: '经堡垒机',
        addressId: 'addr-main',
        hopHostIds: ['host-hop'],
        isDefault: true
      }
    ],
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

test('explicit default direct bypasses jump chains while legacy hosts keep the first chain', async t => {
  const load = await loadModules(t)
  const {
    getDefaultHostJumpChain,
    resolveHostConnectionTarget
  } = await load('/src/shared/host-utils.ts')

  const directHost = makeHost({ defaultConnectionMode: 'direct' })
  assert.equal(getDefaultHostJumpChain(directHost), undefined)
  const directTarget = resolveHostConnectionTarget(directHost)
  assert.equal(directTarget.jumpChain, undefined)
  assert.equal(directTarget.address.id, 'addr-main')

  const legacyHost = makeHost({ jumpChains: [
    {
      id: 'chain-1',
      name: '经堡垒机',
      addressId: 'addr-main',
      hopHostIds: ['host-hop']
    }
  ] })
  assert.equal(getDefaultHostJumpChain(legacyHost)?.id, 'chain-1')
  assert.equal(resolveHostConnectionTarget(legacyHost).jumpChain?.id, 'chain-1')

  const jumpHost = makeHost({ defaultConnectionMode: 'jump' })
  assert.equal(resolveHostConnectionTarget(jumpHost).jumpChain?.id, 'chain-1')
  assert.equal(
    resolveHostConnectionTarget(jumpHost, { direct: true }).jumpChain,
    undefined
  )
})

test('database persists direct and jump defaults and encrypted import keeps the field', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { parseHostAssetsExportPayload } = await load('/src/main/local/host-assets-import.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const now = 1_700_000_000_000
  db.insertHost(makeHost({
    defaultConnectionMode: 'direct',
    createdAt: now,
    updatedAt: now,
    lastUsedAt: now
  }))
  assert.equal(db.listHosts()[0].defaultConnectionMode, 'direct')

  const updated = db.updateHost('host-target', { defaultConnectionMode: 'jump' })
  assert.equal(updated.defaultConnectionMode, 'jump')
  assert.equal(db.listHosts()[0].defaultConnectionMode, 'jump')

  const imported = new GGTermDatabase(':memory:')
  t.after(() => imported.close())
  const importedPayload = parseHostAssetsExportPayload({
    formatVersion: 1,
    exportedAt: '',
    appVersion: '',
    folders: [],
    hosts: [
      {
        id: 'host-jump',
        alias: '堡垒机',
        hostname: '10.0.0.1',
        port: 22,
        username: 'ops',
        folderId: null,
        authMethod: 'password',
        addresses: [
          { id: 'addr-jump', hostname: '10.0.0.1', port: 22, isDefault: true }
        ],
        isPinned: false,
        activeSubAgentCount: 0,
        lastUsedAt: now,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'host-target',
        alias: 'prod-01',
        hostname: '10.0.0.2',
        port: 22,
        username: 'root',
        folderId: null,
        authMethod: 'password',
        addresses: [
          { id: 'addr-main', hostname: '10.0.0.2', port: 22, isDefault: true }
        ],
        jumpChains: [
          {
            id: 'chain-1',
            name: '经堡垒机',
            addressId: 'addr-main',
            hopHostIds: ['host-jump'],
            isDefault: true
          }
        ],
        defaultConnectionMode: 'direct',
        isPinned: false,
        activeSubAgentCount: 0,
        lastUsedAt: now,
        createdAt: now,
        updatedAt: now
      }
    ],
    projects: []
  })
  const importedResult = imported.importEncryptedHostAssets(importedPayload.payload)
  assert.equal(importedResult.ok, true)
  const importedTarget = imported.listHosts().find(host => host.alias === 'prod-01')
  assert.equal(importedTarget.defaultConnectionMode, 'direct')
  assert.equal(importedTarget.jumpChains.length, 1)
})
