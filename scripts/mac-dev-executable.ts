import { execFileSync } from 'node:child_process'
import {
  constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

// The Dock reads the app bundle before the Electron main process sets app.name.
// Keep the stock Electron binary and helpers intact for development and packaging.
export function macDevExecutable(): string {
  const require = createRequire(resolve('package.json'))
  const { productName, build } = require('./package.json')
  const version = require('electron/package.json').version
  const cache = resolve('node_modules/.cache/ggterm', `${version}-${process.arch}-uuid-v1`)
  const bundle = join(cache, `${productName}.app`)
  const executable = join(bundle, 'Contents/MacOS/Electron')
  if (existsSync(executable)) return executable

  mkdirSync(cache, { recursive: true })
  const temp = mkdtempSync(join(cache, 'prepare-'))
  try {
    const copy = join(temp, `${productName}.app`)
    cpSync(resolve(require('electron'), '../../..'), copy, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE
    })
    const plist = join(copy, 'Contents/Info.plist')
    for (const [key, value] of Object.entries({
      CFBundleName: productName,
      CFBundleDisplayName: productName,
      CFBundleIdentifier: `${build.appId}.dev`
    })) {
      execFileSync('plutil', ['-replace', key, '-string', value, plist])
    }
    copyFileSync(build.mac.icon, join(copy, 'Contents/Resources/electron.icns'))
    execFileSync(process.execPath, [resolve('scripts/patch-mac-uuid.mjs'), copy], {
      stdio: 'inherit'
    })
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', copy])
    renameSync(copy, bundle)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return executable
}
