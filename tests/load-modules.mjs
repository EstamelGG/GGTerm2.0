import { resolve } from 'node:path'
import { createServer } from 'vite'

export async function createModuleLoader(extraPlugins = []) {
  const server = await createServer({
    configFile: false,
    ssr: { noExternal: ['electron', '@xterm/xterm', '@xterm/addon-fit'] },
    plugins: [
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
