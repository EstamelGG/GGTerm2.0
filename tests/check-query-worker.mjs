// Verify the electron-vite worker chunk after pnpm build, without the test module loader.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, open, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

const main = new URL('../out/main/', import.meta.url)
const chunks = (await readdir(main)).filter(name => /^result-query-worker-.*\.js$/.test(name))
assert.equal(chunks.length, 1, 'Expected one built query worker')
const dir = await mkdtemp(join(tmpdir(), 'ggterm-built-query-'))
try {
  const file = await open(join(dir, 'sample.json'), 'wx+')
  try {
    const input = { resultId: 'sample.json', path: ['rows'], groupBy: 'host' }
    await file.writeFile(JSON.stringify({ rows: [{ host: 'A' }, { host: 'B' }, { host: 'A' }] }))
    const worker = new Worker(new URL(chunks[0], main), {
      workerData: { fd: file.fd, size: (await file.stat()).size, input }
    })
    const exit = once(worker, 'exit')
    const [reply] = await once(worker, 'message')
    assert.deepEqual(await exit, [0])
    assert.deepEqual(reply.rows, [{ value: 'A', count: 2 }, { value: 'B', count: 1 }])
    console.log('Built worker returned the expected groups.')
  } finally {
    await file.close()
  }
} finally {
  await rm(dir, { force: true, recursive: true })
}
