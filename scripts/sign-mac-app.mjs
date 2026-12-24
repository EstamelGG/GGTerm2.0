import { execFileSync, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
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
const DISTRIBUTION_IDENTITY_PREFIX = 'Developer ID Application: '
const MACHO_MAGICS = new Set([
  'cffaedfe',
  'feedfacf',
  'cefaedfe',
  'feedface',
  'cafebabe',
  'bebafeca',
  'cafebabf',
  'bfbafeca'
])

export function selectDistributionIdentity(identities, configuredIdentity) {
  const available = Array.from(new Set(identities.filter(Boolean)))
  const configured = configuredIdentity?.trim()
  if (configured) {
    if (!configured.startsWith(DISTRIBUTION_IDENTITY_PREFIX)) {
      throw new Error(
        `拒绝使用非 Developer ID Application 证书：${configured}。` +
          '本地和在线发布必须使用 Developer ID Application 发行证书。'
      )
    }
    if (!available.includes(configured)) {
      throw new Error(`钥匙串中没有可用的 Developer ID Application 身份：${configured}`)
    }
    return configured
  }

  const candidates = available
    .filter((identity) => identity.startsWith(DISTRIBUTION_IDENTITY_PREFIX))
    .sort((left, right) => left.localeCompare(right))
  if (candidates.length === 0) {
    throw new Error(
      '未找到有效的 Developer ID Application 发行证书。' +
        '本地发布请先把 Developer ID Application 证书和私钥安装到钥匙串；' +
        '在线发布请导入 MAC_CERTIFICATE_P12。'
    )
  }
  return candidates[0]
}

function listCodeSigningIdentities() {
  const output = execFileSync(
    'security',
    ['find-identity', '-v', '-p', 'codesigning'],
    { encoding: 'utf8' }
  )
  return Array.from(
    output.matchAll(/^\s*\d+\)\s+[0-9A-F]+\s+"([^"]+)"\s*$/gm),
    (match) => match[1]
  )
}

function certificateFromBase64(encoded) {
  const body = encoded.replace(/\s+/g, '')
  const lines = body.match(/.{1,64}/g)?.join('\n') ?? body
  return new X509Certificate(
    `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`
  )
}

function readCertificate(identity) {
  const pem = execFileSync(
    'security',
    ['find-certificate', '-c', identity, '-p'],
    { encoding: 'utf8' }
  )
  return new X509Certificate(pem)
}

function resolveTeamId(identity, certificate) {
  const configured = process.env.GGTERM_MAC_TEAM_ID?.trim()
  if (configured) return configured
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
  const developerCertificateFingerprints = Array.from(
    extractArrayBlock(xml, 'DeveloperCertificates').matchAll(
      /<data>([\s\S]*?)<\/data>/g
    ),
    (match) => certificateFromBase64(match[1]).fingerprint256
  )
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
    developerCertificateFingerprints,
    applicationIdentifier,
    expiration: Number.isFinite(expiration) ? expiration : 0,
    hasProvisionedDevices: /<key>ProvisionedDevices<\/key>\s*<array>\s*<string>/.test(
      xml
    ),
    getTaskAllow: /<key>get-task-allow<\/key>\s*<true\/>/.test(xml)
  }
}

function findProvisioningProfile(teamId, certificateFingerprint) {
  const requiredKeychainGroup = `${teamId}.${packageJson.build.appId}.webauthn`
  const explicit = process.env.GGTERM_MAC_PROVISIONING_PROFILE?.trim()
  if (explicit && !existsSync(explicit)) {
    throw new Error(`找不到指定的 provisioning profile：${explicit}`)
  }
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
    try {
      const profile = parseProvisioningProfile(candidate)
      if (profile.hasProvisionedDevices || profile.getTaskAllow) continue
      if (!profile.developerCertificateFingerprints.includes(certificateFingerprint)) {
        continue
      }
      if (!profile.platforms.includes('OSX')) continue
      if (!profile.teams.includes(teamId)) continue
      if (profile.expiration && profile.expiration < now) continue
      if (
        !wildcardMatches(
          profile.applicationIdentifier,
          `${teamId}.${packageJson.build.appId}`
        )
      ) {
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
  matches.sort(
    (left, right) => right.expiration - left.expiration || right.mtime - left.mtime
  )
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
  const applicationIdentifier = xmlEscape(`${teamId}.${packageJson.build.appId}`)
  const keychainGroup = xmlEscape(`${teamId}.${packageJson.build.appId}.webauthn`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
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

function renderInheritEntitlements() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
</dict>
</plist>
`
}

function resolveEntitlementsFile(teamId, tempDir) {
  const staticPath = join(root, 'build', 'entitlements.mac.plist')
  if (existsSync(staticPath)) {
    const staticContent = readFileSync(staticPath, 'utf8')
    if (
      staticContent.includes(`${teamId}.${packageJson.build.appId}`) &&
      staticContent.includes(`${teamId}.${packageJson.build.appId}.webauthn`)
    ) {
      return staticPath
    }
  }
  const generatedPath = join(tempDir, 'entitlements.mac.plist')
  writeFileSync(generatedPath, renderEntitlements(teamId), 'utf8')
  return generatedPath
}

function resolveInheritEntitlementsFile(tempDir) {
  const staticPath = join(root, 'build', 'entitlements.mac.inherit.plist')
  if (existsSync(staticPath)) return staticPath
  const generatedPath = join(tempDir, 'entitlements.mac.inherit.plist')
  writeFileSync(generatedPath, renderInheritEntitlements(), 'utf8')
  return generatedPath
}

function isMachOFile(filePath) {
  const header = Buffer.alloc(4)
  let fd
  try {
    fd = openSync(filePath, 'r')
    if (readSync(fd, header, 0, 4, 0) < 4) return false
    return MACHO_MAGICS.has(header.toString('hex'))
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function collectSigningTargets(appPath) {
  const bundles = []
  const machOFiles = []
  const visit = (currentPath) => {
    for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const childPath = join(currentPath, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.app') || entry.name.endsWith('.framework')) {
          bundles.push(childPath)
        }
        visit(childPath)
      } else if (entry.isFile() && isMachOFile(childPath)) {
        machOFiles.push(childPath)
      }
    }
  }
  visit(appPath)
  return {
    bundles: bundles.sort((left, right) => right.length - left.length),
    machOFiles: machOFiles.sort((left, right) => right.length - left.length)
  }
}

function signPath(targetPath, identity, entitlementsPath) {
  const args = [
    '--force',
    '--options',
    'runtime',
    '--timestamp',
    '--sign',
    identity
  ]
  if (entitlementsPath) args.push('--entitlements', entitlementsPath)
  args.push(targetPath)
  const result = spawnSync('codesign', args, { stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`codesign 失败：${targetPath}`)
  }
}

function verifyDistributionSignature(appPath, identity, teamId) {
  const verify = spawnSync(
    'codesign',
    ['--verify', '--deep', '--strict', '--verbose=2', appPath],
    { stdio: 'inherit' }
  )
  if (verify.status !== 0) {
    throw new Error(`签名校验失败：${appPath}`)
  }

  const inspected = spawnSync(
    'codesign',
    ['-dv', '--verbose=4', appPath],
    { encoding: 'utf8' }
  )
  const details = `${inspected.stdout ?? ''}\n${inspected.stderr ?? ''}`
  if (inspected.status !== 0 || !details.includes(`Authority=${identity}`)) {
    throw new Error(`签名身份校验失败，应用未使用预期的发行证书：${identity}`)
  }
  if (!details.includes(`TeamIdentifier=${teamId}`)) {
    throw new Error(`签名 Team ID 校验失败，预期：${teamId}`)
  }
  if (!details.includes('(runtime)')) {
    throw new Error('签名未启用 Hardened Runtime')
  }
}

function main() {
  const appPath = resolve(
    process.argv[2] ??
      join(root, 'dist', 'mac-arm64', `${packageJson.productName}.app`)
  )
  if (!existsSync(appPath)) {
    throw new Error(`没有找到待签名应用：${appPath}`)
  }

  const identity = selectDistributionIdentity(
    listCodeSigningIdentities(),
    process.env.GGTERM_MAC_SIGN_IDENTITY
  )
  const certificate = readCertificate(identity)
  const teamId = resolveTeamId(identity, certificate)
  const profile = findProvisioningProfile(teamId, certificate.fingerprint256)
  if (!profile) {
    throw new Error(
      '未找到与 Developer ID Application 证书匹配的 Developer ID provisioning profile。' +
        '请确认描述文件包含 OSX 平台、Bundle ID、keychain-access-groups，且不是开发描述文件。' +
        '也可设置 GGTERM_MAC_PROVISIONING_PROFILE 指向有效的 .provisionprofile 文件。'
    )
  }

  console.log(
    `[mac-sign] identity=${identity} team=${teamId} profile=${basename(profile.filePath)}`
  )
  const tempDir = mkdtempSync(join(tmpdir(), 'ggterm-sign-'))
  try {
    copyFileSync(
      profile.filePath,
      join(appPath, 'Contents', 'embedded.provisionprofile')
    )
    const entitlementsPath = resolveEntitlementsFile(teamId, tempDir)
    const inheritEntitlementsPath = resolveInheritEntitlementsFile(tempDir)
    const { bundles, machOFiles } = collectSigningTargets(appPath)

    for (const filePath of machOFiles) {
      signPath(filePath, identity)
    }
    for (const bundlePath of bundles) {
      signPath(
        bundlePath,
        identity,
        bundlePath.endsWith('.app') ? inheritEntitlementsPath : undefined
      )
    }
    signPath(appPath, identity, entitlementsPath)
    verifyDistributionSignature(appPath, identity, teamId)
    console.log('[mac-sign] Developer ID signature verified on disk')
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
    console.error(`[mac-sign] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
