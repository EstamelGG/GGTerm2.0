import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())
const { GGTermDatabase } = await loader.load('/src/main/db/database.ts')
const { ScheduledTaskRunner } = await loader.load('/src/main/scheduled-task-runner.ts')

const startAt = Date.UTC(2026, 0, 5, 1, 0)

function task(id, patch = {}) {
  return {
    id, name: id, prompt: 'run', enabled: true,
    schedule: { kind: 'interval', everyMinutes: 5, timezone: 'UTC' },
    projectId: null, hostIds: [], localDirs: [], localFiles: [],
    approvalPolicy: 'confirm-all', modelId: 'fixture', reasoningEffort: 'medium',
    runOnThisComputer: false, newThreadEachRun: false, notification: 'important',
    createdAt: 1, updatedAt: 1, nextRunAt: startAt,
    lastRunAt: null, lastRunThreadId: null, lastRunStatus: 'idle',
    ...patch
  }
}

function fixture(t, tasks, start) {
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  db.saveSettings({ scheduledTasks: tasks })
  let now = startAt
  const runs = []
  const notifications = []
  const changes = []
  const current = id => db.getSettings().scheduledTasks.find(task => task.id === id)
  const runner = new ScheduledTaskRunner({
    db,
    now: () => now,
    start(task, settings, finish) {
      const ref = { threadId: 'shared', messageId: 'message-' + runs.length }
      runs.push({ task, settings, ref, finish: (status, error) => finish({ ...ref, status, error }), callback: finish })
      start?.({ task, finish, ref, runner, current })
      return ref
    },
    onChange: () => changes.push(db.getSettings().scheduledTasks),
    notify: (task, status, error) => notifications.push({ id: task.id, status, error })
  })
  return { db, runner, current, runs, notifications, changes, setTime: ts => { now = ts } }
}

test('one active run per task, matching terminal callback only, even when the thread is reused', t => {
  const { runner, current, runs, notifications, changes } = fixture(t, [task('a')], ({ runner, current }) => {
    assert.equal(current('a').lastRunStatus, 'running')
    assert.equal(runner.run('a').ok, false)
  })
  runner.tick()
  assert.equal(current('a').lastRunStatus, 'running')
  assert.equal(current('a').lastRunThreadId, 'shared')
  assert.equal(current('a').nextRunAt, startAt + 300_000)
  assert.equal(runner.run('a').ok, false)
  runner.recoverInterrupted()
  assert.equal(current('a').lastRunStatus, 'running')
  assert.equal(runs.length, 1)
  const first = runs[0]
  first.callback({ ...first.ref, messageId: 'other', status: 'completed' })
  first.callback({ ...first.ref, threadId: 'other', status: 'completed' })
  assert.equal(current('a').lastRunStatus, 'running')
  first.finish('failed', 'provider failed')
  first.finish('completed')
  assert.equal(current('a').lastRunStatus, 'failed')
  assert.equal(current('a').lastRunError, 'provider failed')
  assert.deepEqual(notifications, [{ id: 'a', status: 'failed', error: 'provider failed' }])
  assert.deepEqual(runner.run('a'), { ok: true, threadId: 'shared' })
  first.callback({ ...runs[1].ref, status: 'failed' })
  assert.equal(current('a').lastRunStatus, 'running')
  runs[1].finish('completed')
  assert.equal(current('a').lastRunStatus, 'completed')
  assert.equal(current('a').lastRunError, undefined)
  assert.equal(changes.at(-1)[0].lastRunStatus, 'completed')
  assert.equal(notifications.length, 1)
})

test('cancellation is not success, inline completion works and notification preferences are respected', t => {
  const { runner, current, notifications } = fixture(t, [
    task('a', { notification: 'always' }), task('b', { notification: 'never' }),
    task('c', { notification: 'always' })
  ], ({ task, ref, finish }) => {
    finish({ ...ref, status: task.id === 'a' ? 'cancelled' : task.id === 'b' ? 'failed' : 'completed' })
  })
  runner.tick()
  assert.equal(current('a').lastRunStatus, 'cancelled')
  assert.equal(current('b').lastRunStatus, 'failed')
  assert.equal(current('c').lastRunStatus, 'completed')
  assert.deepEqual(notifications.map(n => n.status), ['cancelled', 'completed'])
})

test('preflight failure leaves no busy task and does not block other due jobs or loop on the same tick', t => {
  const { runner, current, runs, notifications } = fixture(t, [
    task('busy'), task('empty', { prompt: ' ' }), task('ok'), task('later', { nextRunAt: startAt + 1 })
  ], ({ task }) => {
    if (task.id === 'busy') throw new Error('thread busy')
  })
  runner.tick()
  runner.tick()
  assert.equal(runner.run('missing').ok, false)
  assert.equal(current('busy').lastRunStatus, 'failed')
  assert.equal(current('busy').lastRunError, 'thread busy')
  assert.equal(current('empty').lastRunStatus, 'failed')
  assert.equal(current('later').lastRunStatus, 'idle')
  assert.deepEqual(runs.map(r => r.task.id), ['busy', 'ok'])
  assert.deepEqual(notifications.map(n => n.id), ['busy', 'empty'])
})

test('restart recovery skips missed work, never replays one-shots and preserves disabled tasks', t => {
  const running = { lastRunStatus: 'running', lastRunAt: startAt - 5000 }
  const { runner, current, runs, notifications, setTime } = fixture(t, [
    task('once', { ...running, schedule: { kind: 'once', at: startAt, timezone: 'UTC' } }),
    task('repeat', running), task('disabled', { ...running, enabled: false }),
    task('future', { ...running, nextRunAt: startAt + 600_000 })
  ])
  runner.recoverInterrupted()
  runner.recoverInterrupted()
  runner.tick()
  assert.equal(runs.length, 0)
  assert.equal(current('once').enabled, false)
  assert.equal(current('once').nextRunAt, null)
  assert.equal(current('once').lastRunStatus, 'interrupted')
  assert.equal(current('repeat').nextRunAt, startAt + 300_000)
  assert.equal(current('disabled').nextRunAt, null)
  assert.equal(current('future').nextRunAt, startAt + 600_000)
  assert.deepEqual(notifications.map(n => n.id), ['once', 'repeat', 'disabled', 'future'])
  setTime(startAt + 300_000)
  runner.tick()
  assert.deepEqual(runs.map(r => r.task.id), ['repeat'])
})

test('completion preserves edits and ignores deletion or replacement of the original task', t => {
  const { db, runner, current, runs, notifications } = fixture(t, [task('edited'), task('deleted'), task('replaced')])
  runner.tick()
  db.saveSettings({
    scheduledTasks: [
      { ...current('edited'), enabled: false, nextRunAt: null, name: 'new name', notification: 'never' },
      task('replaced', { createdAt: startAt + 1 })
    ]
  })
  for (const run of runs) run.finish('failed', 'too late')
  assert.equal(current('edited').name, 'new name')
  assert.equal(current('edited').enabled, false)
  assert.equal(current('edited').nextRunAt, null)
  assert.equal(current('edited').lastRunStatus, 'failed')
  assert.equal(current('deleted'), undefined)
  assert.equal(current('replaced').lastRunStatus, 'idle')
  assert.equal(notifications.length, 0)
})

test('an invalid timezone cannot stop recovery or prevent other tasks from launching', t => {
  const broken = { kind: 'daily', time: '12:00', timezone: 'unknown/zone' }
  const { runner, current, runs } = fixture(t, [
    task('stale', { lastRunStatus: 'running', schedule: broken }),
    task('bad', { schedule: broken }), task('next')
  ])
  runner.recoverInterrupted()
  runner.tick()
  runner.tick()
  assert.equal(current('stale').lastRunStatus, 'interrupted')
  assert.equal(current('stale').nextRunAt, null)
  assert.equal(current('bad').lastRunStatus, 'failed')
  assert.equal(current('bad').nextRunAt, null)
  assert.deepEqual(runs.map(r => r.task.id), ['next'])
})

test('a one-shot is consumed once, even if starting the run fails', t => {
  const once = { kind: 'once', at: startAt, timezone: 'UTC' }
  const { runner, current, runs } = fixture(t, [task('once', { schedule: once })], () => {
    throw new Error('not configured')
  })
  runner.tick()
  runner.tick()
  assert.equal(runs.length, 1)
  assert.equal(current('once').enabled, false)
  assert.equal(current('once').lastRunStatus, 'failed')
  assert.equal(current('once').nextRunAt, null)
})
