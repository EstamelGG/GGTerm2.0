import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { macDevExecutable } from './scripts/mac-dev-executable'

const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
  version: string
}
const buildMetadata = {
  version: packageMetadata.version,
  buildTime: new Date().toISOString()
}

const config = defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      externalizeDeps: {
        exclude: []
      }
    }
  },
  preload: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'browser-dialog': resolve('src/preload/browser-dialog.ts'),
          'webview-guard': resolve('src/preload/webview-guard.ts')
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    define: {
      __GGTERM_VERSION__: JSON.stringify(buildMetadata.version),
      __GGTERM_BUILD_TIME__: JSON.stringify(buildMetadata.buildTime)
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})

export default defineConfig(({ command }) => {
  if (command === 'serve' && process.platform === 'darwin' && !process.env.ELECTRON_EXEC_PATH) {
    process.env.ELECTRON_EXEC_PATH = macDevExecutable()
  }
  return config
})
