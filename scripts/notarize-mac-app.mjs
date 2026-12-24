import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

export function resolveNotarizationCredentials(env = process.env) {
  const keychainProfile =
    env.GGTERM_NOTARY_KEYCHAIN_PROFILE?.trim() ||
    env.NOTARY_KEYCHAIN_PROFILE?.trim()
  if (keychainProfile) {
    return {
      label: `keychain-profile:${keychainProfile}`,
      args: ['--keychain-profile', keychainProfile]
    }
  }

  const apiKey = env.APPLE_API_KEY?.trim()
  const apiKeyId = env.APPLE_API_KEY_ID?.trim()
  const apiIssuer = env.APPLE_API_ISSUER?.trim()
  if (apiKey || apiKeyId || apiIssuer) {
    if (!apiKey || !apiKeyId || !apiIssuer) {
      throw new Error(
        'Apple API Key 公证凭据不完整：需要同时配置 APPLE_API_KEY、APPLE_API_KEY_ID、APPLE_API_ISSUER。'
      )
    }
    if (!existsSync(apiKey)) {
      throw new Error(`找不到 Apple API Key 文件：${apiKey}`)
    }
    return {
      label: `api-key:${apiKeyId}`,
      args: ['--key', apiKey, '--key-id', apiKeyId, '--issuer', apiIssuer]
    }
  }

  const appleId = env.APPLE_ID?.trim()
  const password = env.APPLE_APP_SPECIFIC_PASSWORD?.trim()
  const teamId =
    env.APPLE_TEAM_ID?.trim() || env.GGTERM_MAC_TEAM_ID?.trim()
  if (appleId || password || teamId) {
    if (!appleId || !password || !teamId) {
      throw new Error(
        'Apple ID 公证凭据不完整：需要同时配置 APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD、APPLE_TEAM_ID。'
      )
    }
    return {
      label: `apple-id:${appleId}`,
      args: ['--apple-id', appleId, '--password', password, '--team-id', teamId]
    }
  }

  throw new Error(
    '缺少 Apple 公证凭据。请配置 APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD、APPLE_TEAM_ID；' +
      '或 APPLE_API_KEY、APPLE_API_KEY_ID、APPLE_API_ISSUER；' +
      '或 GGTERM_NOTARY_KEYCHAIN_PROFILE。'
  )
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0] ?? ''} 失败（退出码 ${result.status ?? 'unknown'}）`)
  }
}

function main() {
  const appPath = resolve(
    process.argv[2] ??
      join(root, 'dist', 'mac-arm64', `${packageJson.productName}.app`)
  )
  if (!existsSync(appPath)) {
    throw new Error(`没有找到待公证应用：${appPath}`)
  }

  const credentials = resolveNotarizationCredentials()
  console.log(`[mac-notarize] credentials=${credentials.label}`)

  const tempDir = mkdtempSync(join(tmpdir(), 'ggterm-notarize-'))
  try {
    const archivePath = join(
      tempDir,
      `${packageJson.productName}-${packageJson.version}-notarize.zip`
    )
    run('ditto', ['-c', '-k', '--keepParent', appPath, archivePath])

    const submission = spawnSync(
      'xcrun',
      [
        'notarytool',
        'submit',
        archivePath,
        '--wait',
        '--output-format',
        'json',
        ...credentials.args
      ],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    )
    const output = `${submission.stdout ?? ''}${submission.stderr ?? ''}`
    if (output.trim()) {
      process.stdout.write(output.endsWith('\n') ? output : `${output}\n`)
    }
    if (submission.status !== 0) {
      throw new Error(`Apple 公证提交失败（退出码 ${submission.status ?? 'unknown'}）`)
    }

    const statuses = Array.from(
      output.matchAll(/"status"\s*:\s*"([^"]+)"/g),
      (match) => match[1]
    )
    const finalStatus = statuses.at(-1)
    if (finalStatus !== 'Accepted') {
      throw new Error(
        `Apple 公证未通过：${finalStatus ?? '无法解析公证结果'}`
      )
    }

    run('xcrun', ['stapler', 'staple', appPath])
    run('xcrun', ['stapler', 'validate', appPath])
    run('codesign', [
      '--verify',
      '--deep',
      '--strict',
      '--verbose=2',
      appPath
    ])
    run('spctl', [
      '--assess',
      '--type',
      'execute',
      '--verbose=4',
      appPath
    ])
    console.log('[mac-notarize] Apple notarization ticket stapled and Gatekeeper accepted')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    main()
  } catch (error) {
    console.error(
      `[mac-notarize] ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(1)
  }
}
