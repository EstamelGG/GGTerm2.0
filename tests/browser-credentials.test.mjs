import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

class MemorySecrets {
  constructor() {
    this.values = new Map()
  }

  getSecret(key) {
    return this.values.get(key) ?? null
  }

  saveSecret(key, value) {
    if (value === null) this.values.delete(key)
    else this.values.set(key, value)
  }
}

test('browser credential origins only accept http and https sites', async (t) => {
  const load = await loadModules(t)
  const { normalizeBrowserCredentialOrigin } = await load(
    '/src/shared/browser-credentials.ts'
  )

  assert.equal(
    normalizeBrowserCredentialOrigin('https://example.com/login?next=/'),
    'https://example.com'
  )
  assert.equal(
    normalizeBrowserCredentialOrigin('http://192.168.1.10:8080/admin'),
    'http://192.168.1.10:8080'
  )
  assert.equal(normalizeBrowserCredentialOrigin('javascript:alert(1)'), null)
  assert.equal(normalizeBrowserCredentialOrigin('file:///tmp/login.html'), null)
  assert.equal(normalizeBrowserCredentialOrigin('about:blank'), null)
  assert.equal(normalizeBrowserCredentialOrigin(''), null)
})

test('browser credential validation reports the invalid field', async (t) => {
  const load = await loadModules(t)
  const { validateBrowserCredentialInput } = await load(
    '/src/shared/browser-credentials.ts'
  )

  assert.deepEqual(
    validateBrowserCredentialInput({
      origin: 'https://example.com/login',
      username: ' alice ',
      password: 'secret'
    }),
    {
      ok: true,
      value: {
        origin: 'https://example.com',
        username: 'alice',
        password: 'secret'
      }
    }
  )
  assert.deepEqual(
    validateBrowserCredentialInput({ origin: 'https://example.com', username: '', password: 'x' }),
    { ok: false, field: 'username', error: '请输入账号' }
  )
  assert.deepEqual(
    validateBrowserCredentialInput({ origin: 'https://example.com', username: 'alice', password: '' }),
    { ok: false, field: 'password', error: '请输入密码' }
  )
  assert.deepEqual(
    validateBrowserCredentialInput({ origin: 'file:///tmp', username: 'alice', password: 'x' }),
    { ok: false, field: 'origin', error: '仅支持保存 HTTP/HTTPS 网站账号' }
  )
})

test('password manager site permissions normalize disabled origins', async (t) => {
  const load = await loadModules(t)
  const {
    isBrowserPasswordManagerEnabledForOrigin,
    normalizeBrowserPasswordDisabledOrigins
  } = await load('/src/shared/browser-credentials.ts')

  assert.deepEqual(
    normalizeBrowserPasswordDisabledOrigins([
      'https://example.com/login',
      'javascript:alert(1)',
      'https://example.com',
      'http://localhost:8080/path',
      123
    ]),
    ['http://localhost:8080', 'https://example.com']
  )
  assert.equal(
    isBrowserPasswordManagerEnabledForOrigin('https://example.com/account', [
      'https://example.com'
    ]),
    false
  )
  assert.equal(
    isBrowserPasswordManagerEnabledForOrigin('https://example.com/account', [
      'https://other.example.com'
    ]),
    true
  )
  assert.equal(
    isBrowserPasswordManagerEnabledForOrigin('file:///tmp/login.html', []),
    false
  )
})

test('browser credential store upserts, filters and deletes stored records', async (t) => {
  const load = await loadModules(t)
  const { BrowserCredentialStore } = await load(
    '/src/main/browser/browser-credentials.ts'
  )
  const secrets = new MemorySecrets()
  let now = 1000
  let nextId = 0
  const store = new BrowserCredentialStore(
    secrets,
    () => {
      now += 10
      return now
    },
    () => `credential-${++nextId}`
  )

  const created = store.save({
    origin: 'https://example.com/login',
    username: 'alice',
    password: 'first-secret'
  })
  assert.equal(created.ok, true)
  assert.equal(created.updated, false)
  assert.equal(created.credential?.id, 'credential-1')
  assert.equal(created.credential?.origin, 'https://example.com')

  const updated = store.save({
    origin: 'https://example.com/account',
    username: 'alice',
    password: 'second-secret'
  })
  assert.equal(updated.ok, true)
  assert.equal(updated.updated, true)
  assert.equal(updated.credential?.id, 'credential-1')
  assert.equal(updated.credential?.password, 'second-secret')

  store.save({
    origin: 'https://example.com',
    username: 'bob',
    password: 'bob-secret'
  })
  store.save({
    origin: 'http://192.168.1.10:8080',
    username: 'root',
    password: 'router-secret'
  })

  assert.equal(store.list().length, 3)
  assert.deepEqual(
    store.list('https://example.com/other').map((item) => item.username),
    ['bob', 'alice']
  )
  assert.deepEqual(
    store.list('http://192.168.1.10:8080').map((item) => item.username),
    ['root']
  )

  const moved = store.save({
    id: 'credential-1',
    origin: 'https://new.example.com/login',
    username: 'alice',
    password: 'moved-secret'
  })
  assert.equal(moved.ok, true)
  assert.equal(moved.updated, true)
  assert.equal(moved.credential?.origin, 'https://new.example.com')
  assert.equal(moved.credential?.password, 'moved-secret')
  assert.deepEqual(
    store.list('https://new.example.com').map((item) => item.username),
    ['alice']
  )

  const conflict = store.save({
    id: 'credential-1',
    origin: 'https://example.com',
    username: 'bob',
    password: 'conflict'
  })
  assert.deepEqual(conflict, { ok: false, error: '该网站已保存此账号' })

  assert.deepEqual(store.delete('credential-1'), { ok: true, deleted: true })
  assert.equal(store.list('https://example.com').length, 1)
  assert.deepEqual(store.delete('credential-1'), {
    ok: false,
    error: '账号不存在或已删除'
  })
  assert.match(secrets.getSecret('browser_credentials_v1') ?? '', /bob-secret/)
})

test('credential fill script safely embeds arbitrary usernames and passwords', async (t) => {
  const load = await loadModules(t)
  const { buildBrowserCredentialFillScript } = await load(
    '/src/shared/browser-credentials.ts'
  )
  const script = buildBrowserCredentialFillScript(
    'a"b\\c\nline',
    'p`${x}</script>\n\u2028'
  )
  assert.doesNotThrow(() => new Function(`return ${script}`))
  assert.match(script, /password-input-not-found/)
  assert.match(script, /dispatchEvent/)
})
