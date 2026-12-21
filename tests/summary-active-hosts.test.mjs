import assert from 'node:assert/strict'
import test from 'node:test'
import { collectActiveSummaryHostIds } from '../src/renderer/src/utils/summary-active-hosts.ts'

const message = (parts) => ({ id: 'message-1', threadId: 'thread-1', role: 'assistant', parts, createdAt: 1 })

test('marks hosts with running execution badges as active', () => {
  const active = collectActiveSummaryHostIds(
    [
      message([
        { id: 'p1', type: 'execution-badge', hostId: 'host-a', hostAlias: 'alpha', command: 'uptime', status: 'running' },
        { id: 'p2', type: 'execution-badge', hostId: 'host-b', hostAlias: 'beta', command: 'uptime', status: 'completed' },
        { id: 'p3', type: 'execution-badge', hostId: 'host-c', hostAlias: 'gamma', command: 'uptime', status: 'failed' }
      ])
    ],
    [],
    []
  )
  assert.deepEqual([...active], ['host-a'])
})

test('marks hosts with pending or approved approval requests as active', () => {
  const active = collectActiveSummaryHostIds(
    [
      message([
        { id: 'p1', type: 'approval-request', hostId: 'host-a', hostAlias: 'alpha', command: 'restart', reason: '', status: 'pending' },
        { id: 'p2', type: 'approval-request', hostId: 'host-b', hostAlias: 'beta', command: 'restart', reason: '', status: 'approved' },
        { id: 'p3', type: 'approval-request', hostId: 'host-c', hostAlias: 'gamma', command: 'restart', reason: '', status: 'executed' },
        { id: 'p4', type: 'approval-request', hostId: 'host-d', hostAlias: 'delta', command: 'restart', reason: '', status: 'rejected' }
      ])
    ],
    [],
    []
  )
  assert.deepEqual([...active], ['host-a', 'host-b'])
})

test('marks hosts with running or pending audit logs as active', () => {
  const entry = (id, hostId, status) => ({
    id,
    threadId: 'thread-1',
    hostId,
    hostAlias: hostId,
    timestamp: '2026-01-01T00:00:00.000Z',
    command: 'uptime',
    summary: '',
    category: 'readonly',
    status
  })
  const active = collectActiveSummaryHostIds(
    [],
    [],
    [
      entry('a1', 'host-a', 'running'),
      entry('a2', 'host-b', 'pending'),
      entry('a3', 'host-c', 'completed'),
      entry('a4', 'host-d', 'failed'),
      entry('a5', 'host-e', 'cancelled')
    ]
  )
  assert.deepEqual([...active], ['host-a', 'host-b'])
})

test('marks hosts with active sub-agents as active', () => {
  const run = (id, hostId, status) => ({ id, threadId: 'thread-1', title: 'task', hostId, hostAlias: hostId, status, steps: [], startedAt: 1, updatedAt: 1 })
  const active = collectActiveSummaryHostIds(
    [],
    [
      run('r1', 'host-a', 'running'),
      run('r2', 'host-b', 'waiting-approval'),
      run('r3', 'host-c', 'completed'),
      run('r4', 'host-d', 'paused'),
      run('r5', 'host-e', 'failed')
    ],
    []
  )
  assert.deepEqual([...active], ['host-a', 'host-b'])
})

test('ignores parts without a host id', () => {
  const active = collectActiveSummaryHostIds(
    [message([{ id: 'p1', type: 'execution-badge', hostAlias: 'local', command: 'ls', status: 'running' }])],
    [{ id: 'r1', threadId: 'thread-1', title: 'task', hostId: '', hostAlias: 'local', status: 'running', steps: [], startedAt: 1, updatedAt: 1 }],
    []
  )
  assert.equal(active.size, 0)
})
