import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

test('skill references deduplicate by actual SKILL.md identity and migrate to the detected path', async t => {
  const load = await loadModules(t)
  const { app } = await load('electron')
  const { DEFAULT_APP_SETTINGS } = await load('/src/shared/bootstrap.ts')
  const { BUILTIN_SKILLS, BUILTIN_SKILLS_VERSION } = await load(
    '/src/main/plugins/builtin-skills.ts'
  )
  const {
    seedBuiltinSkills,
    scanSkills,
    getEnabledSkills,
    readSkillContent
  } = await load('/src/main/plugins/skills.ts')

  const dir = mkdtempSync(join(tmpdir(), 'ggterm-skills-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const userData = join(dir, 'GGTerm')
  const aliasRoot = join(dir, 'legacy-alias')
  symlinkSync(userData, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir')
  app.getPath = () => userData

  const builtinSlug = BUILTIN_SKILLS[0].slug
  const canonicalBuiltin = join(userData, 'builtin-skills', builtinSlug)
  const aliasBuiltin = join(aliasRoot, 'builtin-skills', builtinSlug)
  const managedName = '试验技能'
  const canonicalManaged = join(userData, 'skills', managedName)
  const aliasManaged = join(aliasRoot, 'skills', managedName)
  mkdirSync(canonicalManaged, { recursive: true })
  writeFileSync(
    join(canonicalManaged, 'SKILL.md'),
    `---\nname: "${managedName}"\ndescription: >-\n  测试迁移：\n  多行 YAML 描述\n---\n\n测试正文\n`,
    'utf8'
  )

  let settings = {
    ...DEFAULT_APP_SETTINGS,
    builtinSkillsVersion: BUILTIN_SKILLS_VERSION,
    skills: [
      { path: aliasBuiltin, enabled: true },
      { path: canonicalBuiltin, enabled: false },
      { path: aliasManaged, enabled: true }
    ]
  }
  await seedBuiltinSkills({
    getSettings: () => settings,
    saveSettings: (patch) => {
      settings = { ...settings, ...patch }
      return settings
    }
  })

  const builtinReferences = settings.skills.filter(
    item => item.path.toLowerCase() === canonicalBuiltin.toLowerCase()
  )
  assert.equal(builtinReferences.length, 1)
  assert.equal(builtinReferences[0].path, canonicalBuiltin)
  assert.equal(builtinReferences[0].enabled, false)
  assert.equal(
    settings.skills.find(item => item.path === canonicalManaged)?.enabled,
    true
  )
  assert.ok(
    settings.skills.every(
      item => item.path !== aliasBuiltin && item.path !== aliasManaged
    )
  )

  const scan = await scanSkills(settings)
  const scannedBuiltin = scan.skills.filter(
    skill => skill.path.toLowerCase() === canonicalBuiltin.toLowerCase()
  )
  assert.equal(scannedBuiltin.length, 1)
  assert.equal(scannedBuiltin[0].source, 'builtin')
  assert.equal(scannedBuiltin[0].sourceLabel, '内置')
  assert.equal(scannedBuiltin[0].imported, true)
  assert.equal(scannedBuiltin[0].enabled, false)
  assert.ok(
    !scan.roots.some(
      root =>
        root.source === 'imported' &&
        root.path.toLowerCase() === aliasBuiltin.toLowerCase()
    )
  )
  const scannedManaged = scan.skills.find(skill => skill.path === canonicalManaged)
  assert.equal(scannedManaged?.description, '测试迁移： 多行 YAML 描述')

  const customRoot = join(dir, 'custom-skills')
  mkdirSync(customRoot, { recursive: true })
  symlinkSync(
    canonicalBuiltin,
    join(customRoot, 'duplicate-authoring'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const deduplicatedScan = await scanSkills({
    ...settings,
    skillDirectories: [customRoot]
  })
  assert.equal(
    deduplicatedScan.skills.filter(skill => skill.id === scannedBuiltin[0].id)
      .length,
    1
  )

  const enabled = await getEnabledSkills(settings)
  assert.ok(enabled.some(skill => skill.path === canonicalManaged))
  assert.ok(
    !enabled.some(
      skill => skill.path.toLowerCase() === canonicalBuiltin.toLowerCase()
    )
  )

  const readable = await readSkillContent(settings, scannedManaged.id)
  assert.equal(readable.ok, true)
  assert.equal(readable.skillId, scannedManaged.id)
  assert.equal(readable.directory, canonicalManaged)
  assert.match(readable.content, /测试正文/)
  const escaped = await readSkillContent(settings, scannedManaged.id, '../../outside.txt')
  assert.equal(escaped.ok, false)
  assert.match(escaped.error, /技能目录内部/)
})
