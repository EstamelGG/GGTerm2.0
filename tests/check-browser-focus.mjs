// Run after pnpm build. Use real Electron guests, an isolated profile and a loopback page.
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import electron from 'electron'
import { build } from 'vite'

const dir = await mkdtemp(join(tmpdir(), 'ggterm-focus-'))
try {
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      outDir: dir,
      emptyOutDir: false,
      lib: {
        entry: resolve('tests/fixtures/browser-focus.mjs'),
        formats: ['cjs'], fileName: () => 'fixture.cjs'
      },
      rollupOptions: { external: ['electron', /^node:/] }
    }
  })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const { stdout } = await promisify(execFile)(electron, [
    join(dir, 'fixture.cjs'), resolve('out/preload'),
    '--user-data-dir=' + join(dir, 'profile'), '--disable-background-networking', '--no-first-run'
  ], { env, timeout: 30_000 })
  process.stdout.write(stdout)
} finally {
  await rm(dir, { force: true, recursive: true, maxRetries: 3 })
}
