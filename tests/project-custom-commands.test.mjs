import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('project custom commands reject invalid, duplicate, and system-reserved names', async (t) => {
  const load = await loadModules(t)
  const {
    validateProjectCustomCommandName,
    validateProjectCustomCommands
  } = await load('/src/shared/composer-directives.ts')

  assert.equal(validateProjectCustomCommandName('deploy_web'), null)
  assert.equal(validateProjectCustomCommandName('/Deploy-Web2'), null)
  assert.match(validateProjectCustomCommandName(''), /请输入指令名称/)
  assert.match(validateProjectCustomCommandName('1deploy'), /字母开头/)
  assert.match(validateProjectCustomCommandName('deploy web'), /只能包含/)
  assert.match(validateProjectCustomCommandName('a'.repeat(33)), /32/)
  for (const reserved of ['host', 'ssh', 'deploy', 'release', 'compact', 'web', 'browser']) {
    assert.match(
      validateProjectCustomCommandName(reserved),
      /与系统指令同名/,
      reserved
    )
  }

  assert.match(
    validateProjectCustomCommands([
      { id: 'a', command: 'deploy_web', prompt: '发布 Web' },
      { id: 'b', command: 'DEPLOY_WEB', prompt: '重复指令' }
    ]),
    /同名指令/
  )
  assert.match(
    validateProjectCustomCommands([
      { id: 'a', command: 'deploy_web', prompt: '   ' }
    ]),
    /缺少提示词/
  )
  assert.equal(
    validateProjectCustomCommands([
      { id: 'a', command: 'deploy_web', prompt: '发布 Web' },
      { id: 'b', command: 'check_db', prompt: '检查数据库' }
    ]),
    null
  )
})

test('project custom commands resolve in autocomplete, parsing, and turn directives', async (t) => {
  const load = await loadModules(t)
  const {
    buildTurnDirectiveLines,
    filterSlashCommands,
    getSlashTrigger,
    groupSlashCommands,
    parseComposerInput
  } = await load('/src/shared/composer-directives.ts')

  const projectCommands = [
    {
      id: 'cmd-deploy-web',
      command: 'deploy_web',
      description: '部署 Web 服务',
      prompt: '先检查目标主机现状，再发布并验证健康状态。'
    }
  ]

  assert.equal(getSlashTrigger('/deploy_web', '/deploy_web'.length)?.query, 'deploy_web')
  const matches = filterSlashCommands('deploy_web', projectCommands)
  assert.equal(
    matches.some(
      (item) => item.id === 'project:cmd-deploy-web' && item.command === 'deploy_web'
    ),
    true
  )

  const parsed = parseComposerInput(
    '/deploy_web 生产环境 发布 v2',
    [],
    [],
    [],
    [],
    [],
    projectCommands
  )
  assert.equal(parsed.slashCommand?.id, 'project:cmd-deploy-web')
  assert.equal(parsed.slashCommand?.source, 'project')
  assert.equal(parsed.cleanPrompt, '生产环境 发布 v2')
  const directive = buildTurnDirectiveLines(parsed, new Map()).join('\n')
  assert.match(directive, /\/deploy_web/)
  assert.match(directive, /项目自定义指令/)
  assert.match(directive, /先检查目标主机现状，再发布并验证健康状态/)

  const invalidCollision = [
    { id: 'bad', command: 'deploy', prompt: '不应覆盖系统 deploy 指令' }
  ]
  const builtinParsed = parseComposerInput(
    '/deploy release',
    [],
    [],
    [],
    [],
    [],
    invalidCollision
  )
  assert.equal(builtinParsed.slashCommand?.id, 'deploy')
  assert.equal(
    filterSlashCommands('deploy', invalidCollision).some((item) => item.id === 'project:bad'),
    false
  )

  const groups = groupSlashCommands(filterSlashCommands('', projectCommands))
  assert.deepEqual(
    groups.map((group) => ({
      id: group.id,
      label: group.label,
      names: group.commands.map((item) => item.command)
    })),
    [
      {
        id: 'system',
        label: '系统指令',
        names: [
          'host',
          'inspect',
          'deploy',
          'files',
          'web',
          'plan',
          'goal',
          'compact'
        ]
      },
      {
        id: 'project',
        label: '项目指令',
        names: ['deploy_web']
      }
    ]
  )
})

test('project custom commands persist encrypted and migrate old project tables', async (t) => {
  const load = await loadModules(t)
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createProjectRecord } = await load('/src/shared/records.ts')
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-project-commands-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'project.sqlite')
  const blank = { localDirs: [], localFiles: [], hostIds: [] }

  const db = new GGTermDatabase(dbPath)
  const created = db.insertProject(
    createProjectRecord('proj-1', {
      name: 'Web 项目',
      customCommands: [
        {
          id: 'cmd-1',
          command: 'deploy_web',
          description: '部署 Web',
          prompt: '秘密部署提示词'
        }
      ],
      ...blank
    })
  )
  assert.deepEqual(created.customCommands, [
    {
      id: 'cmd-1',
      command: 'deploy_web',
      description: '部署 Web',
      prompt: '秘密部署提示词'
    }
  ])
  db.updateProject(created.id, {
    customCommands: [
      {
        id: 'cmd-1',
        command: 'deploy_web',
        prompt: '更新后的部署提示词'
      }
    ]
  })
  assert.equal(db.listProjects()[0].customCommands[0].prompt, '更新后的部署提示词')
  db.close()

  const raw = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = raw
      .prepare('SELECT custom_commands_json FROM projects WHERE id = ?')
      .get('proj-1')
    assert.match(String(row.custom_commands_json), /^enc:v1:/)
  } finally {
    raw.close()
  }

  const legacyPath = join(dir, 'legacy.sqlite')
  const legacy = new DatabaseSync(legacyPath)
  legacy.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL DEFAULT '',
      local_dirs_json TEXT NOT NULL DEFAULT '[]',
      local_files_json TEXT NOT NULL DEFAULT '[]',
      host_ids_json TEXT NOT NULL DEFAULT '[]',
      host_account_scope_json TEXT NOT NULL DEFAULT '{}',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    PRAGMA user_version = 1;
  `)
  legacy.close()

  const migrated = new GGTermDatabase(legacyPath)
  migrated.insertProject(
    createProjectRecord('proj-legacy', {
      name: '旧库项目',
      customCommands: [{ id: 'cmd-legacy', command: 'check_db', prompt: '检查数据库状态' }],
      ...blank
    })
  )
  migrated.close()
  const reopened = new GGTermDatabase(legacyPath)
  assert.deepEqual(reopened.listProjects()[0].customCommands, [
    { id: 'cmd-legacy', command: 'check_db', prompt: '检查数据库状态' }
  ])
  reopened.close()
})

test('web fallback project updates preserve and validate custom commands', async (t) => {
  const load = await loadModules(t)
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  const bridge = getBridge()
  const blank = { localDirs: [], localFiles: [], hostIds: [] }
  const created = await bridge.createProject({
    name: 'Web Fallback',
    customCommands: [{ id: 'cmd-1', command: 'deploy_web', prompt: '部署 Web' }],
    ...blank
  })
  assert.equal(created.customCommands?.[0].command, 'deploy_web')

  const updated = await bridge.updateProject(created.id, {
    prompt: '仅更新项目提示词'
  })
  assert.equal(updated?.customCommands?.[0].command, 'deploy_web')

  await assert.rejects(
    () =>
      bridge.updateProject(created.id, {
        customCommands: [{ id: 'bad', command: 'deploy', prompt: '冲突指令' }]
      }),
    /系统指令同名/
  )
})
