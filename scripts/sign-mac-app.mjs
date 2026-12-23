import { execFileSync, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const appPath = resolve(
  process.argv[2] ?? join(root, 'dist', 'mac-arm64', `${packageJson.productName}.app`)
)
const bundleId = packageJson.build?.appId ?? 'com.estamelgg.ggterm2'
const identity =
  process.env.GGTERM_MAC_SIGN_IDENTITY?.trim() ||
  'Apple Development: Zhongxu Ji (APC4742JQU)'

if (!existsSync(appPath)) {
  console.error(`没有找到待签名应用：${appPath}`)
  process.exit(1)
}

function resolveTeamId() {
  const configured = process.env.GGTERM_MAC_TEAM_ID?.trim()
  if (configured) return configured
  const pem = execFileSync(
    'security',
    ['find-certificate', '-c', identity, '-p'],
    { encoding: 'utf8' }
  )
  const certificate = new X509Certificate(pem)
  const match = certificate.subject.match(/^OU=(.+)$/m)
  if (!match?.[1]) {
    throw new Error(`无法从签名证书解析 Team ID：${identity}`)
  }
  return match[1].trim()
}

function extractStrings(block) {
  return Array.from(block.matchAll(/<string>([^<]*)<\/string>/g), (match) => match[1])
}

function extractArrayBlock(xml, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = xml.match(
    new RegExp(`<key>${escapedKey}<\\/key>\\s*<array>([\\s\\S]*?)<\\/array>`)
  )
  return match?.[1] ?? ''
}

function wildcardMatches(pattern, value) {
  return pattern.endsWith('*')
    ? value.startsWith(pattern.slice(0, -1))
    : pattern === value
}

function parseProvisioningProfile(filePath) {
  const xml = execFileSync(
    'security',
    ['cms', '-D', '-i', filePath],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  )
  const teams = extractStrings(extractArrayBlock(xml, 'TeamIdentifier'))
  const platforms = extractStrings(extractArrayBlock(xml, 'Platform'))
  const keychainGroups = extractStrings(extractArrayBlock(xml, 'keychain-access-groups'))
  const applicationIdentifier =
    xml.match(
      /<key>com\.apple\.application-identifier<\/key>\s*<string>([^<]*)<\/string>/
    )?.[1] ?? ''
  const expirationText =
    xml.match(/<key>ExpirationDate<\/key>\s*<date>([^<]*)<\/date>/)?.[1] ?? ''
  const expiration = Date.parse(expirationText)
  return {
    filePath,
    teams,
    platforms,
    keychainGroups,
    applicationIdentifier,
    expiration: Number.isFinite(expiration) ? expiration : 0
  }
}

function findProvisioningProfile(teamId) {
  const requiredKeychainGroup = `${teamId}.${bundleId}.webauthn`
  const explicit = process.env.GGTERM_MAC_PROVISIONING_PROFILE?.trim()
  const candidates = explicit
    ? [explicit]
    : [
        join(homedir(), 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
        join(homedir(), 'Library', 'MobileDevice', 'Provisioning Profiles')
      ].flatMap((directory) => {
        if (!existsSync(directory)) return []
        return readdirSync(directory, { withFileTypes: true })
          .filter(
            (entry) =>
              entry.isFile() &&
              (entry.name.endsWith('.provisionprofile') ||
                entry.name.endsWith('.mobileprovision'))
          )
          .map((entry) => join(directory, entry.name))
      })

  const now = Date.now()
  const matches = []
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const profile = parseProvisioningProfile(candidate)
      if (!profile.platforms.includes('OSX')) continue
      if (!profile.teams.includes(teamId)) continue
      if (profile.expiration && profile.expiration < now) continue
      if (!wildcardMatches(profile.applicationIdentifier, `${teamId}.${bundleId}`)) {
        continue
      }
      if (
        !profile.keychainGroups.some((group) =>
          wildcardMatches(group, requiredKeychainGroup)
        )
      ) {
        continue
      }
      matches.push({
        ...profile,
        mtime: statSync(candidate).mtimeMs
      })
    } catch {
      continue
    }
  }
  matches.sort((left, right) => right.expiration - left.expiration || right.mtime - left.mtime)
  return matches[0] ?? null
}

function xmlEscape(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function renderEntitlements(teamId) {
  const applicationIdentifier = xmlEscape(`${teamId}.${bundleId}`)
  const keychainGroup = xmlEscape(`${teamId}.${bundleId}.webauthn`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.application-identifier</key>
  <string>${applicationIdentifier}</string>
  <key>com.apple.developer.team-identifier</key>
  <string>${xmlEscape(teamId)}</string>
  <key>keychain-access-groups</key>
  <array>
    <string>${keychainGroup}</string>
  </array>
</dict>
</plist>
`
}

function resolveEntitlementsFile(teamId, tempDir) {
  const staticPath = join(root, 'build', 'entitlements.mac.plist')
  if (existsSync(staticPath)) {
    const staticContent = readFileSync(staticPath, 'utf8')
    if (
      staticContent.includes(`${teamId}.${bundleId}`) &&
      staticContent.includes(`${teamId}.${bundleId}.webauthn`)
    ) {
      return staticPath
    }
  }
  const generatedPath = join(tempDir, 'entitlements.mac.plist')
  writeFileSync(generatedPath, renderEntitlements(teamId), 'utf8')
  return generatedPath
}

function findCodeBundles(directory) {
  if (!existsSync(directory)) return []
  const bundles = []
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const childPath = join(current, entry.name)
      if (entry.name.endsWith('.app') || entry.name.endsWith('.framework')) {
        bundles.push(childPath)
        continue
      }
      visit(childPath)
    }
  }
  visit(directory)
  return bundles.sort((left, right) => right.length - left.length)
}

function signPath(targetPath, entitlementsPath) {
  const args = ['--force', '--sign', identity]
  if (entitlementsPath) args.push('--entitlements', entitlementsPath)
  args.push(targetPath)
  const result = spawnSync('codesign', args, { stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`codesign 失败：${targetPath}`)
  }
}

const tempDir = mkdtempSync(join(tmpdir(), 'ggterm-sign-'))
try {
  const teamId = resolveTeamId()
  const profile = findProvisioningProfile(teamId)
  if (!profile) {
    throw new Error(
      '未找到包含 OSX 平台、匹配 Bundle ID 和 keychain-access-groups 的 provisioning profile。' +
        '请设置 GGTERM_MAC_PROVISIONING_PROFILE 指向有效的 .provisionprofile 文件。'
    )
  }
  console.log(`[mac-sign] team=${teamId} profile=${basename(profile.filePath)}`)

  copyFileSync(profile.filePath, join(appPath, 'Contents', 'embedded.provisionprofile'))
  const entitlementsPath = resolveEntitlementsFile(teamId, tempDir)
  const frameworksDir = join(appPath, 'Contents', 'Frameworks')
  for (const bundle of findCodeBundles(frameworksDir)) {
    signPath(bundle)
  }
  signPath(appPath, entitlementsPath)

  const verify = spawnSync(
    'codesign',
    ['--verify', '--deep', '--strict', '--verbose=2', appPath],
    { stdio: 'inherit' }
  )
  if (verify.status !== 0) {
    throw new Error(`签名校验失败：${appPath}`)
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
