import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const WINDOWS_POWERSHELL =
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const WINDOWS_PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const WINDOWS_CMD = 'C:\\Windows\\System32\\cmd.exe'
const WINDOWS_GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'

function createWindowsFs(existing) {
  const normalized = new Set(existing.map((item) => item.toLowerCase()))
  return {
    env: {
      SystemRoot: 'C:\\Windows',
      ComSpec: WINDOWS_CMD,
      ProgramFiles: 'C:\\Program Files',
      Path: 'C:\\Windows\\System32;C:\\Program Files\\PowerShell\\7'
    },
    fileExists: (candidate) => normalized.has(candidate.toLowerCase())
  }
}

test('Windows interactive shells launch PowerShell without the broken -Command - stdin mode', async t => {
  const load = await loadModules(t)
  const { resolveLocalShellCandidates } = await load('/src/main/local/local-shell-command.ts')
  const { env, fileExists } = createWindowsFs([
    WINDOWS_POWERSHELL,
    WINDOWS_PWSH,
    WINDOWS_CMD
  ])

  const auto = resolveLocalShellCandidates('auto', 'interactive', '', {
    platform: 'win32',
    env,
    fileExists
  })
  assert.deepEqual(auto, [
    { file: WINDOWS_PWSH, args: ['-NoLogo', '-NoProfile'] },
    { file: WINDOWS_POWERSHELL, args: ['-NoLogo', '-NoProfile'] },
    { file: WINDOWS_CMD, args: ['/Q'] }
  ])
  for (const candidate of auto) {
    assert.equal(candidate.args.includes('-Command'), false)
    assert.equal(candidate.args.includes('-'), false)
  }

  const explicitPowerShell = resolveLocalShellCandidates('powershell', 'interactive', '', {
    platform: 'win32',
    env,
    fileExists
  })
  assert.deepEqual(explicitPowerShell[0], {
    file: WINDOWS_POWERSHELL,
    args: ['-NoLogo', '-NoProfile']
  })
  assert.deepEqual(explicitPowerShell[1], {
    file: WINDOWS_PWSH,
    args: ['-NoLogo', '-NoProfile']
  })
})

test('Windows shell resolution falls back from missing pwsh to Windows PowerShell and cmd', async t => {
  const load = await loadModules(t)
  const { resolveLocalShellCandidates } = await load('/src/main/local/local-shell-command.ts')

  const withoutPwsh = createWindowsFs([WINDOWS_POWERSHELL, WINDOWS_CMD])
  const autoWithoutPwsh = resolveLocalShellCandidates('auto', 'interactive', '', {
    platform: 'win32',
    ...withoutPwsh
  })
  assert.deepEqual(autoWithoutPwsh, [
    { file: WINDOWS_POWERSHELL, args: ['-NoLogo', '-NoProfile'] },
    { file: WINDOWS_CMD, args: ['/Q'] }
  ])

  const withoutPowerShell = createWindowsFs([WINDOWS_CMD])
  const autoWithoutPowerShell = resolveLocalShellCandidates('auto', 'interactive', '', {
    platform: 'win32',
    ...withoutPowerShell
  })
  assert.deepEqual(autoWithoutPowerShell, [{ file: WINDOWS_CMD, args: ['/Q'] }])

  const cmdOnly = resolveLocalShellCandidates('cmd', 'interactive', '', {
    platform: 'win32',
    ...withoutPowerShell
  })
  assert.deepEqual(cmdOnly, [{ file: WINDOWS_CMD, args: ['/Q'] }])
})

test('Windows PowerShell one-shot commands pass the full script as one UTF-8 -Command argument', async t => {
  const load = await loadModules(t)
  const { resolveLocalShellCandidates } = await load('/src/main/local/local-shell-command.ts')
  const { env, fileExists } = createWindowsFs([
    WINDOWS_POWERSHELL,
    WINDOWS_PWSH,
    WINDOWS_CMD
  ])
  const command = 'Write-Output "中文 & \'quoted\'"\nGet-ChildItem | Where-Object { $_.Name -like "*a b*" }'

  const candidates = resolveLocalShellCandidates('powershell', 'one-shot', command, {
    platform: 'win32',
    env,
    fileExists
  })
  assert.equal(candidates.length, 2)
  for (const candidate of candidates) {
    assert.deepEqual(candidate.args.slice(0, 4), [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command'
    ])
    assert.equal(candidate.args.length, 5)
    assert.equal(
      candidate.args[4].endsWith(command),
      true
    )
    assert.match(candidate.args[4], /OutputEncoding/)
  }
})

test('Windows cmd and Git Bash commands use explicit executable paths and arguments', async t => {
  const load = await loadModules(t)
  const { resolveLocalShellCandidates } = await load('/src/main/local/local-shell-command.ts')
  const { env, fileExists } = createWindowsFs([
    WINDOWS_POWERSHELL,
    WINDOWS_CMD,
    WINDOWS_GIT_BASH
  ])

  assert.deepEqual(
    resolveLocalShellCandidates('cmd', 'one-shot', 'echo hi & exit /b 3', {
      platform: 'win32',
      env,
      fileExists
    }),
    [{ file: WINDOWS_CMD, args: ['/d', '/s', '/c', 'echo hi & exit /b 3'] }]
  )

  const bash = resolveLocalShellCandidates('bash', 'one-shot', 'printf "ok"', {
    platform: 'win32',
    env,
    fileExists
  })
  assert.deepEqual(bash, [{ file: WINDOWS_GIT_BASH, args: ['-lc', 'printf "ok"'] }])

  const missingBash = resolveLocalShellCandidates('bash', 'interactive', '', {
    platform: 'win32',
    ...createWindowsFs([WINDOWS_POWERSHELL, WINDOWS_CMD])
  })
  assert.deepEqual(missingBash, [])
})

test('Unix shells keep their interactive login and one-shot behavior', async t => {
  const load = await loadModules(t)
  const { resolveLocalShellCandidates } = await load('/src/main/local/local-shell-command.ts')
  const exists = (candidate) => ['/bin/zsh', '/bin/bash', '/bin/sh'].includes(candidate)

  assert.deepEqual(
    resolveLocalShellCandidates('auto', 'interactive', '', {
      platform: 'darwin',
      env: { SHELL: '/bin/zsh' },
      fileExists: exists
    }),
    [{ file: '/bin/zsh', args: ['-l', '-i'] }]
  )
  assert.deepEqual(
    resolveLocalShellCandidates('auto', 'interactive', '', {
      platform: 'linux',
      env: { SHELL: '/bin/zsh' },
      fileExists: exists
    }),
    [{ file: '/bin/zsh', args: ['-i'] }]
  )
  assert.deepEqual(
    resolveLocalShellCandidates('sh', 'one-shot', 'printf ok', {
      platform: 'linux',
      env: {},
      fileExists: exists
    }),
    [{ file: '/bin/sh', args: ['-lc', 'printf ok'] }]
  )
})

test('Windows local shell runs one-shot PowerShell commands with readable UTF-8 output', {
  skip: process.platform !== 'win32',
  timeout: 20_000
}, async t => {
  const load = await loadModules(t)
  const { LocalShellManager } = await load('/src/main/local/local-shell-manager.ts')
  const manager = new LocalShellManager()
  t.after(() => manager.disposeAll())

  const oneShot = await manager.execUnified(
    'Write-Output "GGTERM_ONESHOT_OK"; Write-Output "中文输出"',
    { shell: 'auto', tty: false, yieldMs: 8000 }
  )
  assert.equal(oneShot.ok, true, JSON.stringify(oneShot))
  assert.equal(oneShot.exitCode, 0)
  assert.match(oneShot.output, /GGTERM_ONESHOT_OK/)
  assert.match(oneShot.output, /中文输出/)
  assert.doesNotMatch(oneShot.stderr ?? '', /CLIXML/)
})
