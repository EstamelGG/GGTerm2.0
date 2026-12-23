import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const skipChecks = args.includes('--skip-checks')
const message = args
  .filter((arg) => !arg.startsWith('--'))
  .join(' ')
  .trim()

const run = (command, commandArgs) => {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

const git = (gitArgs) =>
  execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8' }).trim()

const dirty = Boolean(git(['status', '--porcelain']))
if (dirty && !message) {
  console.error('工作区有未提交改动，请提供提交说明：')
  console.error('  pnpm ship "feat: describe the change"')
  console.error('如只想重新构建并替换当前提交，请先提交或清理工作区。')
  process.exit(1)
}

if (!skipChecks) {
  run('pnpm', ['typecheck'])
  run('pnpm', ['test'])
}

if (dirty) {
  run('git', ['add', '-A'])
  run('git', ['commit', '-m', message])
}

run('pnpm', ['release:local'])
console.log(`\n已完成提交、构建和本地替换（${git(['rev-parse', '--short', 'HEAD'])}）`)
