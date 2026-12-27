// Run each case in a fresh process:
// node --expose-gc tests/benchmark-result-query-concurrent.mjs [2|4|cancel]
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModuleLoader } from './load-modules.mjs'

const scenario = process.argv[2] ?? '4'
assert.ok(['2', '4', 'cancel'].includes(scenario))
const cancel = scenario === 'cancel'
const concurrency = cancel ? 4 : Number(scenario)
const total = 40_000
const toMiB = bytes => +(bytes / 1024 / 1024).toFixed(1)

async function fixtures(save, create) {
  // Repeat a small block so sample generation does not build the entire object graph.
  const block = Array.from({ length: 100 }, (_, i) => JSON.stringify({
    host: 'srv-' + (i % 10), failed: i % 2 === 0,
    checks: [{ id: i, tags: ['健康', 'process'] }, { id: i + 1, tags: ['disk', 'space'] }],
    detail: { region: { id: i % 3 }, samples: [{ value: i }, { value: i + 2 }] }
  })).join(',')
  const source = '{"data":{"items":[' + (block + ',').repeat(total / 100 - 1) + block + ']}}'
  const owners = []
  for (const threadId of ['query-a', 'query-b']) {
    const saved = await save(threadId, source, 'json', false)
    const tool = create({ deps: { threadId }, runGated: job => job.execute() })
    owners.push({ ...saved, tool })
  }
  return owners
}

const { load, close } = await createModuleLoader()
const dir = mkdtempSync(join(tmpdir(), 'ggterm-query-concurrent-'))
try {
  const { app } = await load('electron')
  app.getPath = () => dir
  const { saveToolResult } = await load('/src/main/local/tool-results.ts')
  const { createResultQueryTool } = await load('/src/main/agent/result-query.ts')
  const owners = await fixtures(saveToolResult, createResultQueryTool)
  const controllers = Array.from({ length: concurrency }, () => new AbortController())
  let started = 0
  let online = 0
  let active = 0
  let maxActive = 0
  let abortedAt
  const trackWorker = worker => {
    started++
    maxActive = Math.max(maxActive, ++active)
    worker.once('exit', () => active--)
    worker.once('online', () => {
      if (++online !== 2 || !cancel) return
      // No fixed sleep. Both workers are online and two requests are queued.
      abortedAt = performance.now()
      controllers[0].abort()
      controllers[2].abort()
    })
  }
  globalThis.gc?.()
  const baseline = process.memoryUsage.rss()
  let peak = baseline
  const cpu = process.cpuUsage()
  const start = performance.now()
  let last = start
  let maxGap = 0
  const sample = () => {
    const now = performance.now()
    maxGap = Math.max(maxGap, now - last)
    last = now
    peak = Math.max(peak, process.memoryUsage.rss())
  }
  process.on('worker', trackWorker)
  const timer = setInterval(sample, 1)
  const replies = await Promise.all(controllers.map(async ({ signal }, i) => {
    const { resultId, tool } = owners[i % owners.length]
    const group = i === 0 || i === 3
    const options = group ? { where: { field: 'failed', equals: true }, groupBy: 'host' } : { limit: 50 }
    const reply = await tool.execute({ resultId, path: ['data', 'items'], ...options },
      { toolCallId: 'sample-' + i, abortSignal: signal })
    return { reply, group, resultId, end: performance.now() }
  })).finally(() => {
    clearInterval(timer)
    process.off('worker', trackWorker)
  })
  sample()
  const used = process.cpuUsage(cpu)
  const processPeak = process.resourceUsage().maxRSS * 1024
  assert.equal(maxActive, 2)
  assert.equal(started, concurrency - (cancel ? 1 : 0))
  assert.equal(active, 0)
  const rowChars = []
  for (const [i, { reply, group, resultId }] of replies.entries()) {
    if (cancel && (i === 0 || i === 2)) {
      assert.equal(reply.ok, false)
      assert.match(reply.error, /cancel/i)
      continue
    }
    assert.ok(reply.ok, reply.error)
    assert.equal(reply.resultId, resultId)
    assert.equal(reply.total, total)
    const length = JSON.stringify(reply.rows).length
    rowChars.push(length)
    assert.ok(length <= 3200)
    if (group) {
      assert.equal(reply.matched, total / 2)
      assert.deepEqual(reply.rows, [0, 2, 4, 6, 8].map(i => ({ value: 'srv-' + i, count: total / 10 })))
    } else {
      assert.equal(reply.matched, total)
      assert.ok(reply.rows.length > 0 && reply.rows.length < 50)
      assert.equal(reply.nextOffset, reply.rows.length)
      assert.equal(reply.rows.at(-1).checks[0].id, reply.rows.length - 1)
    }
  }
  console.log(JSON.stringify({
    scenario, concurrency, total, bytesPerFile: owners[0].outputBytes, started, maxActive, rowChars,
    elapsedMs: +(last - start).toFixed(2), cpuMs: (used.user + used.system) / 1000,
    maxTickGapMs: +maxGap.toFixed(2), baselineMiB: toMiB(baseline),
    sampledPeakMiB: toMiB(peak), processPeakMiB: toMiB(processPeak),
    ...(cancel ? {
      activeCancelMs: +(replies[0].end - abortedAt).toFixed(2),
      queuedCancelMs: +(replies[2].end - abortedAt).toFixed(2)
    } : {})
  }))
} finally {
  await close()
  rmSync(dir, { recursive: true, force: true })
}
