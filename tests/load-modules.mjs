import { dirname, resolve } from 'node:path'
import { createServer } from 'vite'

export async function createModuleLoader(extraPlugins = []) {
  const server = await createServer({
    configFile: false,
    ssr: { noExternal: ['electron', '@xterm/xterm', '@xterm/addon-fit'] },
    plugins: [
      {
        // Mirror electron-vite's worker factory. Node 24 runs the real worker
        // source in isolation, without passing a test module graph to it.
        name: 'node-worker',
        enforce: 'pre',
        resolveId(id, importer) {
          if (importer && id.endsWith('?nodeWorker')) {
            return '\0test-worker:' + resolve(dirname(importer), id.split('?')[0])
          }
        },
        load(id) {
          if (!id.startsWith('\0test-worker:')) return
          const file = JSON.stringify(id.slice('\0test-worker:'.length))
          return `import { Worker } from 'node:worker_threads'
            export default options => new Worker(${file}, options)`
        }
      },
      {
        name: 'mock-electron',
        enforce: 'pre',
        resolveId: id => id === 'electron' ? '\0mock-electron' : null,
        load: id => id === '\0mock-electron' ? 'export const app = {}, shell = {}' : null
      },
      ...extraPlugins
    ],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true }
  })
  return {
    load: path => server.ssrLoadModule(path),
    close: () => server.close()
  }
}

export async function loadModules(t, extraPlugins = []) {
  const loader = await createModuleLoader(extraPlugins)
  t.after(() => loader.close())
  return loader.load
}
