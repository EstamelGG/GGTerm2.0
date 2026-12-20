import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('scheduled task recurrence calculates interval and calendar runs', async t => {
  const load = await loadModules(t)
  const { getNextScheduledRunAt } = await load('/src/shared/scheduled-tasks.ts')
  const from = Date.UTC(2026, 0, 5, 0, 0)

  assert.equal(
    getNextScheduledRunAt({ kind: 'interval', everyMinutes: 15, timezone: 'UTC' }, from),
    from + 15 * 60_000
  )
  assert.equal(
    getNextScheduledRunAt({ kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' }, from),
    Date.UTC(2026, 0, 5, 1, 0)
  )
  assert.equal(
    getNextScheduledRunAt({ kind: 'weekdays', time: '09:00', timezone: 'Asia/Shanghai' }, from),
    Date.UTC(2026, 0, 5, 1, 0)
  )
  assert.equal(
    getNextScheduledRunAt({ kind: 'weekly', time: '09:00', weekdays: [2], timezone: 'Asia/Shanghai' }, from),
    Date.UTC(2026, 0, 6, 1, 0)
  )
  assert.equal(
    getNextScheduledRunAt({ kind: 'monthly', time: '09:00', dayOfMonth: 6, timezone: 'Asia/Shanghai' }, from),
    Date.UTC(2026, 0, 6, 1, 0)
  )
})

test('once schedules do not run again after their timestamp', async t => {
  const load = await loadModules(t)
  const { getNextScheduledRunAt } = await load('/src/shared/scheduled-tasks.ts')
  const at = Date.UTC(2026, 0, 5, 1, 0)
  assert.equal(getNextScheduledRunAt({ kind: 'once', at, timezone: 'UTC' }, at - 1), at)
  assert.equal(getNextScheduledRunAt({ kind: 'once', at, timezone: 'UTC' }, at), null)
})
