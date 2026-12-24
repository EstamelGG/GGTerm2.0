import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('folder paths and descendants handle missing parents, unordered rows and cycles', async t => {
  const load = await loadModules(t)
  const {
    buildFolderPath,
    getAncestorFolderIds,
    getDescendantFolderIds
  } = await load('/src/shared/host-utils.ts')
  const folders = [
    { id: 'b', parentId: 'a', name: 'B' },
    { id: 'a', parentId: null, name: 'A' },
    { id: 'c', parentId: 'b', name: 'C' }
  ]
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  assert.equal(buildFolderPath(byId, 'c'), 'A / B / C')
  assert.equal(buildFolderPath(folders, 'missing', ''), '')
  assert.deepEqual(getAncestorFolderIds(folders, 'c'), ['a', 'b', 'c'])
  byId.get('a').parentId = 'c'
  assert.deepEqual(getDescendantFolderIds(folders, 'a'), new Set(['a', 'b', 'c']))
  assert.equal(buildFolderPath(folders, 'c'), 'A / B / C')
})

for (const storage of ['SQLite', 'web']) {
  test(`${storage} moves only exclusive resources and applies edits at the destination`, async t => {
    const load = await loadModules(t)
    const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
    const { GGTermDatabase } = await load('/src/main/db/database.ts')
    const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
    const db = new GGTermDatabase(':memory:')
    t.after(() => db.close())
    const api = storage === 'web' ? getBridge() : {
      createProject: input => db.insertProject(createProjectRecord(input.name, input)),
      createThread: input => db.insertThread(createThreadRecord(input.title, input, db.getSettings())),
      updateThread: (id, patch) => db.updateThread(id, patch),
      moveThreadsToProject: input => db.moveThreadsToProject(input.threadIds, input.projectId),
      bootstrap: () => ({ projects: db.listProjects() })
    }
    const blank = { localDirs: [], localFiles: [], hostIds: [] }
    const source = await api.createProject({ name: 'source', ...blank })
    const target = await api.createProject({ name: 'target', ...blank })
    const project = async id => (await api.bootstrap()).projects.find(item => item.id === id)
    const shared = { projectId: source.id, localDirs: ['/shared'], hostIds: ['h'] }
    const first = await api.createThread({
      ...shared, title: 'first', localFiles: ['/old'], hostAccountScope: { h: ['a', 'b'] }
    })
    const second = await api.createThread({
      ...shared, title: 'second', localFiles: [], hostAccountScope: { h: ['b'] }
    })
    assert.equal(await api.updateThread(first.id, { projectId: 'missing' }), null)
    await api.updateThread(first.id, {
      projectId: target.id, localFiles: ['/new'], hostAccountScope: { h: ['c'] }
    })
    const old = await project(source.id)
    assert.deepEqual(old.localDirs, ['/shared'])
    assert.deepEqual(old.localFiles, [])
    assert.deepEqual(old.hostAccountScope, { h: ['b'] })
    const next = await project(target.id)
    assert.deepEqual(next.localFiles, ['/new'])
    assert.deepEqual(next.hostAccountScope, { h: ['c'] })

    const moved = await api.moveThreadsToProject({
      threadIds: [second.id, second.id, first.id], projectId: target.id
    })
    assert.equal(moved.threads.length, 2)
    assert.deepEqual((await project(source.id)).hostIds, [])
    assert.deepEqual((await project(target.id)).hostAccountScope, { h: ['c', 'b'] })
    const again = await api.moveThreadsToProject({ threadIds: [second.id], projectId: target.id })
    assert.deepEqual(again.projects, [])
  })
}

test('project prompt persists and follows thread project moves', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const {
    composeSystemPromptWithProject,
    resolveThreadProjectPrompt
  } = await load('/src/main/agent/llm-helpers.ts')

  const dir = mkdtempSync(join(tmpdir(), 'ggterm-project-prompt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new GGTermDatabase(join(dir, 'workspace.sqlite'))
  t.after(() => db.close())

  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const projA = db.insertProject(
    createProjectRecord('proj-a', { name: 'Prod Cluster', prompt: '## 生产规范\n- 严禁直接重启', ...blank })
  )
  const projB = db.insertProject(
    createProjectRecord('proj-b', { name: 'Staging', prompt: '测试环境允许重建容器', ...blank })
  )
  assert.equal(db.listProjects().find(p => p.id === projA.id)?.prompt, '## 生产规范\n- 严禁直接重启')

  const thread = db.insertThread(
    createThreadRecord('t-1', { title: '排查', projectId: projA.id, ...blank }, db.getSettings())
  )
  const basePrompt = 'BASE_SYSTEM_PROMPT'

  const promptInA = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.match(promptInA, /Prod Cluster/)
  assert.match(promptInA, /严禁直接重启/)
  assert.match(
    promptInA,
    new RegExp(`<project-prompt project-id="${projA.id}" project-name="Prod Cluster">`)
  )
  assert.match(promptInA, /<\/project-prompt>/)

  // Move to project B: project B prompt takes effect, project A prompt is completely gone.
  db.moveThreadsToProject([thread.id], projB.id)
  const promptInB = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.match(promptInB, /Staging/)
  assert.match(promptInB, /测试环境允许重建容器/)
  assert.doesNotMatch(promptInB, /严禁直接重启/)
  assert.match(promptInB, new RegExp(`<project-prompt project-id="${projB.id}"`))
  assert.doesNotMatch(promptInB, new RegExp(projA.id))

  // Move out of project: exact byte-identical base prompt with zero project instructions.
  db.moveThreadsToProject([thread.id], null)
  const promptOutside = composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id))
  assert.equal(promptOutside, basePrompt)

  // Clearing project prompt removes it from DB and runtime.
  db.moveThreadsToProject([thread.id], projA.id)
  db.updateProject(projA.id, { prompt: '   ' })
  assert.equal(db.listProjects().find(p => p.id === projA.id)?.prompt, undefined)
  assert.equal(composeSystemPromptWithProject(basePrompt, resolveThreadProjectPrompt(db, thread.id)), basePrompt)
})

test('project prompt scope transitions tell the model to drop old project behaviors', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const {
    buildProjectScopeTransitionNotice,
    composeSystemPromptWithProject,
    projectScopeSnapshot,
    resolveThreadProjectPrompt
  } = await load('/src/main/agent/llm-helpers.ts')

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const blank = { localDirs: [], localFiles: [], hosts: [], hostIds: [] }
  const projA = db.insertProject(
    createProjectRecord('proj-a', {
      name: 'Prod Cluster',
      prompt: '每次对话完成后，输出“喵～”',
      ...blank
    })
  )
  const projB = db.insertProject(
    createProjectRecord('proj-b', {
      name: 'Staging',
      prompt: '输出英文总结',
      ...blank
    })
  )
  const thread = db.insertThread(
    createThreadRecord('t-1', { title: '排查', projectId: projA.id, ...blank }, db.getSettings())
  )
  const basePrompt = 'BASE_SYSTEM_PROMPT'

  const firstContext = resolveThreadProjectPrompt(db, thread.id)
  assert.equal(firstContext?.projectId, projA.id)
  assert.equal(
    buildProjectScopeTransitionNotice(null, firstContext, false),
    null,
    'first turn has no prior assistant messages to correct'
  )
  db.saveThreadProjectScopeState(thread.id, projectScopeSnapshot(firstContext))
  assert.deepEqual(db.getThreadProjectScopeState(thread.id), {
    projectId: projA.id,
    projectName: 'Prod Cluster',
    promptHash: projectScopeSnapshot(firstContext).promptHash
  })

  const sameProjectNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    resolveThreadProjectPrompt(db, thread.id),
    true
  )
  assert.equal(sameProjectNotice, null)

  // Move out of the project: the old prompt and its catchphrase must be dropped explicitly.
  db.moveThreadsToProject([thread.id], null)
  const outsideContext = resolveThreadProjectPrompt(db, thread.id)
  assert.equal(outsideContext, null)
  const movedOutNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    outsideContext,
    true
  )
  assert.match(movedOutNotice, /moved out of project "Prod Cluster"/)
  assert.match(movedOutNotice, /do not continue or imitate/i)
  assert.match(movedOutNotice, /catchphrases/i)
  const movedOutPrompt = composeSystemPromptWithProject(basePrompt, outsideContext, movedOutNotice)
  assert.match(movedOutPrompt, /\[Project Scope Notice\]/)
  assert.doesNotMatch(movedOutPrompt, /<project-prompt\s+project-id=/)
  assert.doesNotMatch(movedOutPrompt, /喵/)
  assert.match(basePrompt, /^BASE_SYSTEM_PROMPT$/)

  db.saveThreadProjectScopeState(thread.id, projectScopeSnapshot(outsideContext))
  const afterMoveNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    resolveThreadProjectPrompt(db, thread.id),
    true
  )
  assert.equal(afterMoveNotice, null)

  // Move into another project and edit its prompt: each change produces a scope notice.
  db.moveThreadsToProject([thread.id], projB.id)
  const stagingContext = resolveThreadProjectPrompt(db, thread.id)
  const movedInNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    stagingContext,
    true
  )
  assert.match(movedInNotice, /moved into project "Staging"/)
  const stagingPrompt = composeSystemPromptWithProject(basePrompt, stagingContext, movedInNotice)
  assert.match(stagingPrompt, /输出英文总结/)
  assert.doesNotMatch(stagingPrompt, /喵/)
  assert.match(stagingPrompt, new RegExp(`<project-prompt project-id="${projB.id}"`))
  db.saveThreadProjectScopeState(thread.id, projectScopeSnapshot(stagingContext))

  db.updateProject(projB.id, { prompt: '输出英文总结，并附上风险等级' })
  const updatedContext = resolveThreadProjectPrompt(db, thread.id)
  const editedNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    updatedContext,
    true
  )
  assert.match(editedNotice, /have been updated since the previous turn/)
  const editedPrompt = composeSystemPromptWithProject(basePrompt, updatedContext, editedNotice)
  assert.match(editedPrompt, /并附上风险等级/)
  assert.doesNotMatch(editedPrompt, /输出英文总结\n<\/project_instructions>/)
  db.saveThreadProjectScopeState(thread.id, projectScopeSnapshot(updatedContext))

  db.moveThreadsToProject([thread.id], projA.id)
  const switchedContext = resolveThreadProjectPrompt(db, thread.id)
  const switchedNotice = buildProjectScopeTransitionNotice(
    db.getThreadProjectScopeState(thread.id),
    switchedContext,
    true
  )
  assert.match(switchedNotice, /moved from project "Staging"/)
  assert.match(switchedNotice, /to project "Prod Cluster"/)
  const switchedPrompt = composeSystemPromptWithProject(basePrompt, switchedContext, switchedNotice)
  assert.match(switchedPrompt, /喵～/)
  assert.doesNotMatch(switchedPrompt, /并附上风险等级/)
  assert.match(switchedPrompt, new RegExp(`<project-prompt project-id="${projA.id}"`))
  assert.doesNotMatch(switchedPrompt, new RegExp(`<project-prompt project-id="${projB.id}"`))

  // Legacy threads moved before scope tracking existed still get a reset notice outside projects.
  const legacyNotice = buildProjectScopeTransitionNotice(null, null, true)
  assert.match(legacyNotice, /not part of any project/)
  assert.match(legacyNotice, /do not continue or imitate/i)

  // Scope state is cleaned up with the thread.
  db.deleteThread(thread.id)
  assert.equal(db.getThreadProjectScopeState(thread.id), null)
})

test('explicit project resource updates persist to all project threads only', async t => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord, createThreadRecord } = await load('/src/shared/records.ts')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const project = db.insertProject(
    createProjectRecord('proj-a', { name: 'Office', ...blank, hostIds: ['host-a'] })
  )
  const otherProject = db.insertProject(
    createProjectRecord('proj-b', { name: 'Other', ...blank })
  )
  const inProject = db.insertThread(
    createThreadRecord('thread-a', { title: 'A', projectId: project.id, ...blank, hostIds: ['host-a'] }, db.getSettings())
  )
  const inProjectTwo = db.insertThread(
    createThreadRecord('thread-b', { title: 'B', projectId: project.id, ...blank, hostIds: ['host-a'] }, db.getSettings())
  )
  const outside = db.insertThread(
    createThreadRecord('thread-c', { title: 'C', projectId: otherProject.id, ...blank }, db.getSettings())
  )

  db.updateProject(project.id, {
    localDirs: ['/project'],
    localFiles: ['/project/file.txt'],
    hostIds: ['host-a', 'host-b'],
    hostAccountScope: { 'host-b': ['ops'] }
  })

  const threads = new Map(db.listThreads().map((thread) => [thread.id, thread]))
  for (const id of [inProject.id, inProjectTwo.id]) {
    const thread = threads.get(id)
    assert.deepEqual(thread.localDirs, ['/project'])
    assert.deepEqual(thread.localFiles, ['/project/file.txt'])
    assert.deepEqual(thread.hostIds, ['host-a', 'host-b'])
    assert.deepEqual(thread.hostAccountScope, { 'host-b': ['ops'] })
  }
  assert.deepEqual(threads.get(outside.id).hostIds, [])
  assert.deepEqual(threads.get(outside.id).localDirs, [])
})
