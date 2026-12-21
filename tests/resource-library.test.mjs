import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('resource library keeps session files, screenshots, and random temp dirs under app userData', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const rootDir = mkdtempSync(join(tmpdir(), 'ggterm-resource-library-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const userData = join(rootDir, 'GGTerm')
  app.getPath = () => userData

  const {
    createRandomResourceTempDir,
    createSessionRandomTempDir,
    getResourceLibraryRoot,
    getScreenshotResourceDir,
    getSessionArtifactsDir,
    getSessionResourceDir,
    getSessionScreenshotsDir,
    getSessionTmpRoot,
    getSessionWorkspaceDir,
    removeSessionResourceDir
  } = await load('/src/main/local/resource-library.ts')
  const { getSessionTempDir, removeSessionTempDir } = await load(
    '/src/main/local/default-workspace.ts'
  )

  const libraryRoot = getResourceLibraryRoot()
  assert.equal(libraryRoot, join(userData, 'resource-library'))

  const sessionDir = getSessionResourceDir('thread/with:odd chars')
  assert.ok(existsSync(libraryRoot))
  assert.ok(sessionDir.startsWith(join(libraryRoot, 'sessions')))
  assert.ok(existsSync(sessionDir))
  const workspaceDir = getSessionWorkspaceDir('thread/with:odd chars')
  assert.equal(getSessionTempDir('thread/with:odd chars'), workspaceDir)
  assert.ok(workspaceDir.startsWith(sessionDir))
  assert.equal(getSessionArtifactsDir('thread/with:odd chars').startsWith(sessionDir), true)
  assert.equal(getSessionTmpRoot('thread/with:odd chars').startsWith(sessionDir), true)
  removeSessionTempDir('thread/with:odd chars')
  assert.equal(existsSync(sessionDir), false)

  const screenshotDir = getScreenshotResourceDir('thread:abc:sub:run-1')
  assert.equal(screenshotDir, getSessionScreenshotsDir('abc'))
  assert.ok(screenshotDir.startsWith(join(libraryRoot, 'sessions', 'abc', 'screenshots')))
  assert.ok(existsSync(screenshotDir))

  const firstTemp = createRandomResourceTempDir('ggterm-skill-repo')
  const secondTemp = createRandomResourceTempDir('ggterm-skill-repo')
  assert.ok(firstTemp.startsWith(join(libraryRoot, 'tmp')))
  assert.ok(secondTemp.startsWith(join(libraryRoot, 'tmp')))
  assert.notEqual(firstTemp, secondTemp)
  assert.ok(existsSync(firstTemp))
  assert.ok(existsSync(secondTemp))
  const sessionTemp = createSessionRandomTempDir('abc', 'run')
  assert.ok(sessionTemp.startsWith(getSessionTmpRoot('abc')))
  assert.ok(existsSync(sessionTemp))

  removeSessionResourceDir('../escape')
  assert.ok(existsSync(join(libraryRoot, 'sessions')))
})
