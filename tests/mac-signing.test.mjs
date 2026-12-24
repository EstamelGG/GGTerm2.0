import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { selectDistributionIdentity } from '../scripts/sign-mac-app.mjs'
import { resolveNotarizationCredentials } from '../scripts/notarize-mac-app.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const developerId = 'Developer ID Application: Example (TEAMID123)'
const appleDevelopment = 'Apple Development: Example (TEAMID123)'

test('macOS packaging only accepts Developer ID Application certificates', () => {
  assert.equal(
    selectDistributionIdentity([appleDevelopment, developerId]),
    developerId
  )
  assert.equal(
    selectDistributionIdentity([developerId], developerId),
    developerId
  )
  assert.throws(
    () => selectDistributionIdentity([appleDevelopment]),
    /Developer ID Application/
  )
  assert.throws(
    () => selectDistributionIdentity([appleDevelopment, developerId], appleDevelopment),
    /拒绝使用非 Developer ID Application/
  )
  assert.throws(
    () =>
      selectDistributionIdentity(
        [developerId],
        'Developer ID Application: Missing (TEAMID123)'
      ),
    /钥匙串中没有可用/
  )
})

test('macOS notarization resolves supported credential modes', () => {
  assert.deepEqual(
    resolveNotarizationCredentials({
      APPLE_ID: 'dev@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'app-password',
      APPLE_TEAM_ID: 'TEAMID123'
    }).args,
    [
      '--apple-id',
      'dev@example.com',
      '--password',
      'app-password',
      '--team-id',
      'TEAMID123'
    ]
  )

  assert.deepEqual(
    resolveNotarizationCredentials({
      GGTERM_NOTARY_KEYCHAIN_PROFILE: 'ggterm-notary'
    }).args,
    ['--keychain-profile', 'ggterm-notary']
  )

  assert.throws(
    () => resolveNotarizationCredentials({ APPLE_ID: 'dev@example.com' }),
    /公证凭据不完整/
  )
  assert.throws(
    () => resolveNotarizationCredentials({}),
    /缺少 Apple 公证凭据/
  )

  const tempDir = mkdtempSync(join(tmpdir(), 'ggterm-notary-test-'))
  try {
    const keyPath = join(tempDir, 'AuthKey.p8')
    writeFileSync(keyPath, 'test-key', 'utf8')
    assert.deepEqual(
      resolveNotarizationCredentials({
        APPLE_API_KEY: keyPath,
        APPLE_API_KEY_ID: 'KEYID123',
        APPLE_API_ISSUER: 'issuer-uuid'
      }).args,
      ['--key', keyPath, '--key-id', 'KEYID123', '--issuer', 'issuer-uuid']
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('macOS distribution scripts and workflow require signing and notarization', () => {
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.match(packageJson.scripts['dist:mac'], /scripts\/notarize-mac-app\.mjs/)
  assert.match(packageJson.scripts['dist:mac'], /scripts\/sign-mac-app\.mjs/)

  const entitlements = readFileSync(
    join(root, 'build', 'entitlements.mac.plist'),
    'utf8'
  )
  assert.match(entitlements, /com\.apple\.security\.cs\.allow-jit/)
  assert.match(entitlements, /com\.apple\.security\.cs\.allow-unsigned-executable-memory/)
  assert.match(entitlements, /com\.apple\.security\.cs\.disable-library-validation/)

  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'release.yml'),
    'utf8'
  )
  for (const secret of [
    'MAC_CERTIFICATE_P12',
    'MAC_CERTIFICATE_PASSWORD',
    'MAC_PROVISIONING_PROFILE',
    'APPLE_ID',
    'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID'
  ]) {
    assert.match(workflow, new RegExp(`secrets\\.${secret}`))
  }
  assert.match(workflow, /pnpm dist:mac/)
})
