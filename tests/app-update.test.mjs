import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadModules } from './load-modules.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('GitHub release helpers map versions and update errors', async (t) => {
  const load = await loadModules(t)
  const update = await load('/src/shared/update.ts')

  assert.equal(update.APP_UPDATE_REPOSITORY.owner, 'EstamelGG')
  assert.equal(update.APP_UPDATE_REPOSITORY.repo, 'GGTerm2.0')
  assert.equal(
    update.getUpdateReleaseUrl('v2.1.0'),
    'https://github.com/EstamelGG/GGTerm2.0/releases/tag/v2.1.0'
  )
  assert.equal(
    update.getUpdateReleaseUrl('2.1.0'),
    'https://github.com/EstamelGG/GGTerm2.0/releases/tag/v2.1.0'
  )
  assert.match(
    update.getFriendlyUpdateError('missing file', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'),
    /latest\.yml/
  )
  assert.match(
    update.getFriendlyUpdateError('request failed: net::ERR_INTERNET_DISCONNECTED'),
    /网络连接/
  )
  assert.equal(update.getFriendlyUpdateError('  custom error  '), 'custom error')
})

test('packaging and release workflow publish electron-updater metadata', () => {
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.ok(packageJson.dependencies['electron-updater'])
  assert.ok(packageJson.build.publish.some((entry) =>
    entry.provider === 'github' &&
    entry.owner === 'EstamelGG' &&
    entry.repo === 'GGTerm2.0' &&
    entry.releaseType === 'release'
  ))
  assert.ok(packageJson.build.extraResources.some((entry) =>
    entry.from === 'build/app-update.yml' && entry.to === 'app-update.yml'
  ))
  assert.match(packageJson.scripts['dist:mac'], /ditto -c -k/)
  assert.match(packageJson.scripts['dist:mac'], /write-mac-update-metadata\.mjs/)

  const updateConfig = readFileSync(join(root, 'build', 'app-update.yml'), 'utf8')
  assert.match(updateConfig, /provider: github/)
  assert.match(updateConfig, /owner: EstamelGG/)
  assert.match(updateConfig, /repo: GGTerm2\.0/)
  assert.match(updateConfig, /updaterCacheDirName: ggterm2-updater/)

  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'release.yml'),
    'utf8'
  )
  assert.match(workflow, /latest-mac\.yml/)
  assert.match(workflow, /latest\.yml/)
  assert.match(workflow, /\.exe\.blockmap/)
})
