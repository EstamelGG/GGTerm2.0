import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// Standalone renderer config so the UI shell can be previewed or verified in a browser without Electron.
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  define: {
    __GGTERM_VERSION__: JSON.stringify(version),
    __GGTERM_BUILD_TIME__: JSON.stringify(new Date().toISOString())
  },
  resolve: {
    alias: {
      '@renderer': resolve(import.meta.dirname, 'src/renderer/src'),
      '@shared': resolve(import.meta.dirname, 'src/shared')
    }
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5179,
    strictPort: true
  }
})
