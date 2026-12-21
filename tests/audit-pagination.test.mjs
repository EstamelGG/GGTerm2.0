import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

function createAuditEntry(index, overrides = {}) {
  return {
    id: `audit-${index}`,
    threadId: `thread-${index % 3}`,
    hostId: `host-${index % 2}`,
    hostAlias: `host-${index % 2}`,
    timestamp: '12:00',
    command: `echo item-${index}`,
    summary: `Summary ${index}`,
    category: index % 4 === 0 ? 'mutation' : 'readonly',
    status: 'completed',
    outputPreview: `preview-${index}`,
    output: `full output ${index}`,
    ...overrides
  }
}

test('audit logs page through all records and filter without the old 100-row cap', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  for (let index = 0; index < 150; index += 1) {
    db.insertAuditLog(createAuditEntry(index), 1_000 + index)
  }

  assert.equal(db.listAuditLogs().length, 100)

  const firstPage = db.listAuditLogsPage({ limit: 50, offset: 0 })
  assert.equal(firstPage.total, 150)
  assert.equal(firstPage.entries.length, 50)
  assert.equal(firstPage.entries[0].id, 'audit-149')

  const lastPage = db.listAuditLogsPage({ limit: 50, offset: 100 })
  assert.equal(lastPage.total, 150)
  assert.equal(lastPage.entries.length, 50)
  assert.equal(lastPage.entries.at(-1).id, 'audit-0')

  const filtered = db.listAuditLogsPage({
    hostId: 'host-1',
    threadId: 'thread-2',
    category: 'readonly',
    limit: 20,
    offset: 0
  })
  assert.ok(filtered.total > 0)
  assert.ok(
    filtered.entries.every(
      entry =>
        entry.hostId === 'host-1' &&
        entry.threadId === 'thread-2' &&
        entry.category === 'readonly'
    )
  )

  const metadataSearch = db.listAuditLogsPage({ query: 'summary 149', limit: 10 })
  assert.equal(metadataSearch.total, 1)
  assert.equal(metadataSearch.entries[0].id, 'audit-149')
})

test('audit output search covers records beyond the first 100 and respects scope', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  for (let index = 0; index < 150; index += 1) {
    db.insertAuditLog(
      createAuditEntry(index, {
        output: index === 0 ? 'unique-output-needle' : `full output ${index}`
      }),
      2_000 + index
    )
  }

  assert.deepEqual(db.searchAuditLogOutputs('unique-output-needle'), ['audit-0'])
  assert.deepEqual(
    db.searchAuditLogOutputs('unique-output-needle', { hostId: 'host-1' }),
    []
  )

  const outputPage = db.listAuditLogsPage({ query: 'unique-output-needle', limit: 10 })
  assert.equal(outputPage.total, 1)
  assert.equal(outputPage.entries[0].id, 'audit-0')
})
