import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ShellLaunchKind } from '@shared/ipc'

export type LocalShellMode = 'interactive' | 'one-shot'

export interface LocalShellCandidate {
  file: string
  args: string[]
}

export interface ResolveLocalShellOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  fileExists?: (candidatePath: string) => boolean
  userShell?: string
}

function defaultFileExists(candidatePath: string): boolean {
  try {
    return fs.statSync(candidatePath).isFile()
  } catch {
    return false
  }
}

function defaultUserShell(): string | undefined {
  try {
    return os.userInfo().shell || undefined
  } catch {
    return undefined
  }
}

function uniquePaths(candidates: Array<string | null | undefined>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const candidate of candidates) {
    if (!candidate) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(candidate)
  }
  return result
}

function findOnWindowsPath(
  executableName: string,
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean
): string | null {
  const pathValue = env.Path ?? env.PATH ?? ''
  const directories = pathValue
    .split(';')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
  for (const directory of directories) {
    const candidate = path.win32.join(directory, executableName)
    if (fileExists(candidate)) return candidate
  }
  return null
}

function resolveWindowsPowerShell(
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean
): string | null {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? 'C:\\Windows'
  const systemPowerShell = path.win32.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
  const candidates = [
    systemPowerShell,
    findOnWindowsPath('powershell.exe', env, fileExists)
  ]
  return candidates.find((candidate): candidate is string => Boolean(candidate && fileExists(candidate))) ?? null
}

function resolveWindowsPwsh(
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean
): string[] {
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES
  const programFilesX86 = env['ProgramFiles(x86)'] ?? env.PROGRAMFILES_X86
  const localAppData = env.LOCALAPPDATA ?? env.LocalAppData
  return uniquePaths([
    findOnWindowsPath('pwsh.exe', env, fileExists),
    programFiles ? path.win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe') : null,
    programFilesX86
      ? path.win32.join(programFilesX86, 'PowerShell', '7', 'pwsh.exe')
      : null,
    localAppData
      ? path.win32.join(localAppData, 'Microsoft', 'WindowsApps', 'pwsh.exe')
      : null
  ]).filter(fileExists)
}

function resolveWindowsCmd(
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean
): string {
  const comSpec = env.ComSpec ?? env.COMSPEC
  if (comSpec && fileExists(comSpec)) return comSpec
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? 'C:\\Windows'
  const systemCmd = path.win32.join(systemRoot, 'System32', 'cmd.exe')
  if (fileExists(systemCmd)) return systemCmd
  return comSpec || 'cmd.exe'
}

function resolveWindowsGitBash(
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean
): string[] {
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES
  const programFilesX86 = env['ProgramFiles(x86)'] ?? env.PROGRAMFILES_X86
  const localAppData = env.LOCALAPPDATA ?? env.LocalAppData
  return uniquePaths([
    programFiles ? path.win32.join(programFiles, 'Git', 'bin', 'bash.exe') : null,
    programFiles ? path.win32.join(programFiles, 'Git', 'usr', 'bin', 'bash.exe') : null,
    programFilesX86 ? path.win32.join(programFilesX86, 'Git', 'bin', 'bash.exe') : null,
    localAppData
      ? path.win32.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe')
      : null,
    findOnWindowsPath('bash.exe', env, fileExists)
  ]).filter(fileExists)
}

function windowsPowerShellArgs(mode: LocalShellMode, command: string): string[] {
  if (mode === 'interactive') {
    // Windows PowerShell treats "-Command -" as redirected stdin and ConPTY is not a redirected stream.
    return ['-NoLogo', '-NoProfile']
  }
  // Hidden non-PTY children otherwise fall back to the Windows OEM code page, garbling UTF-8 output.
  const utf8Command = `$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', utf8Command]
}

function resolveUnixShell(
  shell: ShellLaunchKind,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  fileExists: (candidatePath: string) => boolean,
  options: ResolveLocalShellOptions
): string {
  if (shell === 'sh') return '/bin/sh'
  if (shell === 'bash') return fileExists('/bin/bash') ? '/bin/bash' : '/bin/sh'
  if (shell === 'auto') {
    const preferred =
      env.SHELL?.trim() ||
      (platform === 'darwin'
        ? (options.userShell ?? defaultUserShell())
        : undefined)
    if (preferred) return preferred
  }
  return fileExists('/bin/bash') ? '/bin/bash' : '/bin/sh'
}

export function resolveLocalShellCandidates(
  shell: ShellLaunchKind,
  mode: LocalShellMode,
  command = '',
  options: ResolveLocalShellOptions = {}
): LocalShellCandidate[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const fileExists = options.fileExists ?? defaultFileExists

  if (platform !== 'win32') {
    const file = resolveUnixShell(shell, platform, env, fileExists, options)
    const login =
      platform === 'darwin' &&
      shell === 'auto' &&
      ['zsh', 'bash', 'sh', 'ksh', 'fish'].includes(path.posix.basename(file))
    const args = mode === 'one-shot' ? ['-lc', command] : login ? ['-l', '-i'] : ['-i']
    return [{ file, args }]
  }

  const cmdFile = resolveWindowsCmd(env, fileExists)
  const cmdCandidate = (): LocalShellCandidate => ({
    file: cmdFile,
    args: mode === 'one-shot' ? ['/d', '/s', '/c', command] : ['/Q']
  })

  if (shell === 'cmd') return [cmdCandidate()]

  if (shell === 'bash' || shell === 'sh') {
    const candidates = resolveWindowsGitBash(env, fileExists)
    return candidates.map((file) => ({
      file,
      args: mode === 'one-shot' ? ['-lc', command] : ['-i']
    }))
  }

  const pwshCandidates = resolveWindowsPwsh(env, fileExists).map((file) => ({
    file,
    args: windowsPowerShellArgs(mode, command)
  }))
  const legacyPowerShell = resolveWindowsPowerShell(env, fileExists)
  const legacyCandidates = legacyPowerShell
    ? [{ file: legacyPowerShell, args: windowsPowerShellArgs(mode, command) }]
    : []

  if (shell === 'powershell') {
    const candidates = [...legacyCandidates, ...pwshCandidates]
    return candidates.length > 0 ? candidates : [cmdCandidate()]
  }

  return [...pwshCandidates, ...legacyCandidates, cmdCandidate()]
}
