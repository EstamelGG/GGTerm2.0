import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('macOS WebAuthn keychain group matches the signed entitlement', async (t) => {
  const load = await loadModules(t)
  const {
    DEFAULT_MAC_WEBAUTHN_BUNDLE_ID,
    resolveMacWebAuthnKeychainGroup
  } = await load('/src/shared/webauthn.ts')

  assert.equal(resolveMacWebAuthnKeychainGroup(), null)
  assert.equal(resolveMacWebAuthnKeychainGroup('  '), null)
  assert.equal(
    resolveMacWebAuthnKeychainGroup('TEAMID123'),
    `TEAMID123.${DEFAULT_MAC_WEBAUTHN_BUNDLE_ID}.webauthn`
  )
  assert.equal(
    resolveMacWebAuthnKeychainGroup('  TEAMID123  ', '  com.example.dev  '),
    'TEAMID123.com.example.dev.webauthn'
  )

  const packageJson = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  )
  assert.match(packageJson.scripts['dist:mac'], /node scripts\/sign-mac-app\.mjs/)

  const signScript = readFileSync(
    new URL('../scripts/sign-mac-app.mjs', import.meta.url),
    'utf8'
  )
  assert.match(signScript, /embedded\.provisionprofile/)
  assert.match(signScript, /keychain-access-groups/)
  assert.match(signScript, /com\.apple\.application-identifier/)
})

test('WebAuthn account labels prefer display name and include username when distinct', async (t) => {
  const load = await loadModules(t)
  const { formatWebAuthnAccountLabel } = await load('/src/shared/webauthn.ts')

  assert.equal(
    formatWebAuthnAccountLabel({
      credentialId: 'cred-1',
      displayName: 'Alice Zhang',
      name: 'alice@example.com'
    }),
    'Alice Zhang (alice@example.com)'
  )
  assert.equal(
    formatWebAuthnAccountLabel({
      credentialId: 'cred-2',
      displayName: 'Alice Zhang',
      name: 'Alice Zhang'
    }),
    'Alice Zhang'
  )
  assert.equal(
    formatWebAuthnAccountLabel({ credentialId: 'cred-3', name: 'alice@example.com' }),
    'alice@example.com'
  )
  assert.equal(formatWebAuthnAccountLabel({ credentialId: 'cred-4' }), 'cred-4')
})
