import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') {
  console.error('release:local 目前只支持 macOS')
  process.exit(1)
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { version, productName } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const installedApp = `/Applications/${productName}.app`
const builtApp = join(root, 'dist', 'mac-arm64', `${productName}.app`)
const zipPath = join(root, 'dist', `${productName}-${version}-arm64-mac.zip`)

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

run('pnpm', ['dist:mac'])

if (!existsSync(builtApp)) {
  console.error(`没有找到构建产物：${builtApp}`)
  process.exit(1)
}

spawnSync('osascript', ['-e', `tell application "${productName}" to quit`], { stdio: 'ignore' })
const isRunning = () =>
  spawnSync('pgrep', ['-f', `${installedApp}/Contents/MacOS/${productName}`], { stdio: 'ignore' })
    .status === 0

for (let attempt = 0; attempt < 20 && isRunning(); attempt += 1) {
  await sleep(250)
}
if (isRunning()) {
  spawnSync('pkill', ['-f', `${installedApp}/Contents/MacOS/${productName}`], { stdio: 'ignore' })
  await sleep(500)
}

if (existsSync(installedApp)) {
  const trash = join(homedir(), '.Trash')
  mkdirSync(trash, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '')
  renameSync(installedApp, join(trash, `${productName}-old-${stamp}.app`))
}

execFileSync('ditto', [builtApp, installedApp], { stdio: 'inherit' })
execFileSync('open', [installedApp], { stdio: 'inherit' })

console.log(`\n已替换并启动 ${installedApp}`)
console.log(`安装包：${zipPath}`)
