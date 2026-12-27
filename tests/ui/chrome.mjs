// Isolated browser checks use real renderer modules without opening a GGTerm profile.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createServer } from 'vite'

const chrome = process.env.CHROME_BIN ?? (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : process.platform === 'win32'
    ? join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe')
    : 'google-chrome')

export async function checkInChrome(script, { widths = [1024], expected = 'passed', previews = [] } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'ggterm-ui-'))
  const fixture = join(import.meta.dirname, script).replaceAll('\\', '/')
  let server
  try {
    server = await createServer({
      cacheDir: join(profile, 'vite'),
      configFile: 'vite.renderer.config.ts',
      plugins: [{
        name: 'ui-fixture',
        transformIndexHtml: {
          order: 'pre',
          handler: () => `<!doctype html><html><head><meta charset="utf-8"></head>
            <body><div id="root"></div><script type="module" src="/@fs/${fixture}"></script></body></html>`
        }
      }],
      server: { host: '127.0.0.1', port: 45192, strictPort: false, hmr: false }
    })
    await server.listen()
    for (const width of widths) {
      const url = server.resolvedUrls.local[0] + '?width=' + width
      const run = (...args) => promisify(execFile)(chrome, [
        '--headless', '--disable-background-networking', '--disable-sync', '--no-first-run',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--user-data-dir=' + join(profile, 'chrome-' + width),
        '--window-size=' + width + ',1300', '--force-device-scale-factor=1',
        '--virtual-time-budget=3000', ...args
      ], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 })
      const { stdout } = await run('--dump-dom', url)
      const result = stdout.match(/data-ui-test="([^"]+)"/)?.[1]
      assert.equal(result, expected, script + ' at ' + width + 'px: ' + (result ?? 'fixture did not finish'))
      const output = process.env.GGTERM_UI_SCREENSHOTS
      if (output && previews.length) {
        await mkdir(output, { recursive: true })
        for (const name of previews) {
          const path = resolve(output, name + '-' + width + '.png')
          await run('--screenshot=' + path, url + '&preview=' + encodeURIComponent(name))
        }
      }
    }
  } finally {
    await server?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}
