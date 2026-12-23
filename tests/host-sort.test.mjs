import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const baseHostInput = {
  hostname: '10.0.0.1',
  port: 22,
  username: 'root',
  authMethod: 'password'
}

test('host assets always sort by alias instead of recent use or update time', async (t) => {
  const load = await loadModules(t)
  const { compareHostAliases } = await load('/src/shared/host-sort.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createHostRecord } = await load('/src/shared/records.ts')

  assert.deepEqual(
    ['Host 10', 'Host 2', 'Host 1'].sort((left, right) =>
      compareHostAliases({ alias: left, id: left }, { alias: right, id: right })
    ),
    ['Host 1', 'Host 2', 'Host 10']
  )

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  const aliases = [
    'PG数据库(机械-仲裁-9-PAF)',
    'ESXI 103',
    'ESXI 102',
    'ESXI 101',
    'Zabbix+Grafana(212主)',
    'Zabbix+Grafana(213备)',
    'PG数据库(SSD-备-205-PAF)',
    'PG数据库(SSD-主-204-PAF)'
  ]
  aliases.forEach((alias, index) => {
    const host = createHostRecord(`host-${index}`, { ...baseHostInput, alias })
    db.insertHost({
      ...host,
      lastUsedAt: 1_000 - index,
      updatedAt: 1_000 - index
    })
  })

  assert.deepEqual(
    db.listHosts().map((host) => host.alias),
    [
      'ESXI 101',
      'ESXI 102',
      'ESXI 103',
      'PG数据库(机械-仲裁-9-PAF)',
      'PG数据库(SSD-备-205-PAF)',
      'PG数据库(SSD-主-204-PAF)',
      'Zabbix+Grafana(212主)',
      'Zabbix+Grafana(213备)'
    ]
  )
})
