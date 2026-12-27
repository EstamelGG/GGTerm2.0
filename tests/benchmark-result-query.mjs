// Run in a fresh process via node --expose-gc tests/benchmark-result-query.mjs [json|text].
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModuleLoader } from './load-modules.mjs'

const format = process.argv[2] ?? 'json'
assert.ok(format === 'json' || format === 'text')
const { load, close } = await createModuleLoader()
const dir = mkdtempSync(join(tmpdir(), 'ggterm-query-bench-'))
try {
  const { app } = await load('electron')
  app.getPath = () => dir
  const { saveToolResult } = await load('/src/main/local/tool-results.ts')
  const { createResultQueryTool } = await load('/src/main/agent/result-query.ts')
  const threadId = 'query-bench'
  const tool = createResultQueryTool({ deps: { threadId }, runGated: job => job.execute() })
  const block = Array.from({ length: 100 }, (_, i) => JSON.stringify({
    host: 'srv-' + (i % 10), failed: i % 2 === 0, detail: 'x'.repeat(64)
  })).join(format === 'json' ? ',' : '\n')
  const repetitions = Math.floor(31_900_000 / (block.length + 1))
  const total = 100 * repetitions
  const saved = await saveToolResult(threadId, format === 'json'
    ? '{"rows":[' + (block + ',').repeat(repetitions - 1) + block + ']}'
    : (block + '\n').repeat(repetitions), format, false)
  const input = format === 'json'
    ? { resultId: saved.resultId, path: ['rows'], where: { field: 'failed', equals: true }, groupBy: 'host' }
    : { resultId: saved.resultId, offset: total - 5 }
  globalThis.gc?.()
  const cpu = process.cpuUsage()
  const start = performance.now()
  let last = start
  let maxGap = 0
  const sample = () => {
    const now = performance.now()
    maxGap = Math.max(maxGap, now - last)
    last = now
  }
  const timer = setInterval(sample, 1)
  const response = await tool.execute(input, { toolCallId: 'sample' }).finally(() => clearInterval(timer))
  sample()
  const used = process.cpuUsage(cpu)
  assert.equal(response.ok, true, response.error)
  assert.equal(response.total, total)
  assert.equal(response.rows.length, 5)
  if (format === 'json') {
    assert.equal(response.matched, total / 2)
    assert.ok(response.rows.every(({ count }) => count === total / 10))
  } else {
    assert.ok(response.rows[4].includes('srv-9'))
  }
  console.log(JSON.stringify({ format, total, bytes: saved.outputBytes, responseChars: JSON.stringify(response).length,
    elapsedMs: Math.round(last - start), cpuMs: Math.round((used.user + used.system) / 1000),
    maxTickGapMs: Math.round(maxGap), peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) }))
} finally {
  await close()
  rmSync(dir, { recursive: true, force: true })
}
