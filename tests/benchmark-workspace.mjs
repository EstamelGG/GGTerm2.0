// Run after pnpm build. Electron uses a disposable profile and only synthetic data.
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import electron from 'electron'
import { createModuleLoader } from './load-modules.mjs'

const dir = await mkdtemp(join(tmpdir(), 'ggterm-workspace-'))
const { load, close } = await createModuleLoader()
try {
  const { createEmptyBootstrapPayload, DEFAULT_APP_SETTINGS } = await load('/src/shared/bootstrap.ts')
  const { createThreadRecord } = await load('/src/shared/records.ts')
  const { IPC_CHANNELS } = await load('/src/shared/ipc.ts')
  const { readWorkspaceChanges } = await load('/src/shared/workspace-changes.ts')
  const state = createEmptyBootstrapPayload(DEFAULT_APP_SETTINGS)
  for (let i = 0; i < 1000; i++) {
    const id = 'thread-' + i
    const thread = createThreadRecord(id, { title: 'Fixture chat ' + i }, state.settings)
    state.threads.push(thread)
    state.messagesByThread[id] = ['user', 'assistant'].map((role, n) => ({
      threadId: id, role, id: role + i, createdAt: 1_700_000_000_000 + i * 2 + n,
      parts: [{ type: 'text', id: 'part', text: '合成内容'.repeat(20) }]
    }))
  }
  const source = {
    listHosts: () => [],
    listThreads: () => state.threads,
    listThreadsByIds: ids => state.threads.filter(t => ids.includes(t.id))
  }
  const patch = { kind: 'threadMetadata', threadId: 'thread-999' }
  const data = {
    channels: IPC_CHANNELS, state, patch,
    all: readWorkspaceChanges(['threadMetadata'], source, () => []),
    one: readWorkspaceChanges([patch], source, () => [])
  }
  await writeFile(join(dir, 'data.json'), JSON.stringify(data))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const { stdout, stderr } = await promisify(execFile)(electron, [
    resolve('tests/fixtures/workspace-window.cjs'), dir, resolve('out'),
    '--user-data-dir=' + join(dir, 'profile'), '--disable-background-networking', '--no-first-run'
  ], { timeout: 60_000, env })
  if (stderr) process.stderr.write(stderr)
  process.stdout.write(stdout)
} finally {
  await close()
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
