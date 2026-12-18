import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

if (process.platform === 'win32') {
  process.exit(0)
}

const require = createRequire(import.meta.url)

try {
  const pkgPath = require.resolve('node-pty/package.json')
  const pkgDir = path.dirname(pkgPath)
  const candidates = [
    path.join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    path.join(pkgDir, 'build', 'Release', 'spawn-helper')
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    const mode = fs.statSync(candidate).mode
    if ((mode & 0o111) !== 0o111) {
      fs.chmodSync(candidate, mode | 0o755)
    }
  }
} catch {
  // node-pty is optional during installs that omit optional dependencies.
}
