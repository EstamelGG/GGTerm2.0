import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

function makeHost(overrides = {}) {
  return {
    id: 'host-target',
    alias: 'Target',
    hostname: '10.0.0.1',
    port: 22,
    username: 'root',
    folderId: null,
    authMethod: 'password',
    accounts: [],
    addresses: [],
    jumpChains: [],
    isPinned: false,
    activeSubAgentCount: 0,
    lastUsedAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

test('shell route options always list direct routes first even when a jump chain is default', async t => {
  const load = await loadModules(t)
  const { buildShellRouteOptions } = await load('/src/renderer/src/utils/shell-routes.ts')

  const hop = makeHost({ id: 'host-hop', alias: 'NAS WG', hostname: '192.168.5.27' })
  const host = makeHost({
    addresses: [
      { id: 'addr-public', label: '公网', hostname: '120.78.151.245', port: 2222, isDefault: false },
      { id: 'addr-internal', label: '内网', hostname: '192.168.5.27', port: 22, isDefault: true }
    ],
    jumpChains: [
      {
        id: 'chain-1',
        name: '经 NAS',
        addressId: 'addr-internal',
        hopHostIds: ['host-hop'],
        isDefault: true
      }
    ]
  })

  const options = buildShellRouteOptions(host, [host, hop], [host, hop], 'jump:chain-1')

  assert.deepEqual(
    options.map(option => option.kind),
    ['direct', 'direct', 'jump']
  )
  assert.equal(options[0].id, 'direct:addr-internal')
  assert.match(options[0].label, /^直连/)
  assert.equal(options[1].id, 'direct:addr-public')
  assert.equal(options[2].id, 'jump:chain-1')
  assert.match(options[2].sublabel, /^默认/)
  assert.deepEqual(options[2].hopHostIds, ['host-hop'])
})

test('shell route options keep direct available when no jump chain is configured', async t => {
  const load = await loadModules(t)
  const { buildShellRouteOptions } = await load('/src/renderer/src/utils/shell-routes.ts')

  const host = makeHost({
    addresses: [
      { id: 'addr-a', label: '备用', hostname: '10.0.0.2', port: 22, isDefault: false },
      { id: 'addr-b', label: '默认地址', hostname: '10.0.0.1', port: 22, isDefault: true }
    ]
  })

  const options = buildShellRouteOptions(host, [host], [host], 'direct:addr-b')

  assert.equal(options.length, 2)
  assert.equal(options[0].id, 'direct:addr-b')
  assert.match(options[0].sublabel, /^默认/)
  assert.equal(options[1].id, 'direct:addr-a')
})

test('shell route detail names the jump hops and final address', async t => {
  const load = await loadModules(t)
  const {
    buildShellRouteOptions,
    describeShellRouteDetail
  } = await load('/src/renderer/src/utils/shell-routes.ts')

  const firstHop = makeHost({ id: 'host-hop-1', alias: '入口跳板' })
  const secondHop = makeHost({ id: 'host-hop-2', alias: 'NAS WG' })
  const host = makeHost({
    addresses: [
      { id: 'addr-target', label: '内网', hostname: '192.168.5.27', port: 33322, isDefault: true }
    ],
    jumpChains: [
      {
        id: 'chain-main',
        name: '主链路',
        addressId: 'addr-target',
        hopHostIds: ['host-hop-1', 'host-hop-2'],
        isDefault: true
      }
    ]
  })
  const allHosts = [host, firstHop, secondHop]
  const options = buildShellRouteOptions(host, allHosts, allHosts, 'direct:addr-target')

  assert.equal(
    describeShellRouteDetail(options[0], allHosts),
    '→ 192.168.5.27:33322'
  )
  assert.equal(
    describeShellRouteDetail(options[1], allHosts),
    '主链路（入口跳板 → NAS WG） → 192.168.5.27:33322'
  )
})
