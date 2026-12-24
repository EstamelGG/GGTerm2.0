import { translate } from '@shared/i18n'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { parse as parseYaml } from 'yaml'
import { app } from 'electron'
import { errorMessage } from '@shared/error-message'
import type {
  AppSettings,
  SkillCreateInput,
  SkillDescriptor,
  SkillEditResult,
  SkillMutationResult,
  SkillReference,
  SkillScanResult,
  SkillScanRoot,
  SkillSourceKind,
  SkillUpdateInput
} from '@shared/types'
import { BUILTIN_SKILLS, BUILTIN_SKILLS_VERSION } from './builtin-skills'
import { createRandomResourceTempDir } from '../local/resource-library'

const MAX_SCAN_DEPTH = 4
const MAX_SCANNED_SKILLS = 500
const MAX_SKILL_READ_CHARS = 60_000
const MAX_SKILL_CONTENT_CHARS = 200_000
const MAX_SKILL_NAME_CHARS = 80
const MAX_SKILL_DESCRIPTION_CHARS = 400
const MAX_IMPORTED_SKILL_FILES = 300
const MAX_IMPORTED_SKILL_BYTES = 10 * 1024 * 1024
const execFileAsync = promisify(execFile)
const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo'
])

const SOURCE_LABELS: Record<SkillSourceKind, string> = {
  codex: 'Codex',
  claude: 'Claude',
  agents: 'Agents',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  ggterm: 'GGTerm2',
  builtin: '内置',
  custom: '自定义',
  imported: '已引用'
}

export interface SkillReadResult {
  ok: boolean
  skillId?: string
  name?: string
  path?: string
  directory?: string
  content?: string
  error?: string
}

export interface SkillRepoInstallResult {
  ok: boolean
  installed?: boolean
  path?: string
  name?: string
  description?: string
  available?: Array<{ path: string; name: string; description: string }>
  error?: string
}

interface SkillRootDefinition {
  path: string
  label: string
  source: SkillSourceKind
}

interface ParsedSkillFile {
  name: string
  description: string
}

interface InspectedSkillFile {
  identity: string
  id: string
  dir: string
  realDir: string
  filePath: string
  realFilePath: string
  parsed: ParsedSkillFile
}

interface LocatedSkill extends InspectedSkillFile {
  root: SkillRootDefinition
}

function isPathInside(baseDir: string, targetPath: string): boolean {
  const relative = path.relative(baseDir, targetPath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function createFileIdentity(
  stats: { dev: number; ino: number },
  realFilePath: string
): string {
  return stats.ino ? `${stats.dev}:${stats.ino}` : `path:${realFilePath}`
}

function createSkillId(identity: string): string {
  return `skill-${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`
}

function normalizeDescription(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function getManagedSkillsRoot(): string {
  return path.join(app.getPath('userData'), 'skills')
}

function getBuiltinSkillsRoot(): string {
  return path.join(app.getPath('userData'), 'builtin-skills')
}

let builtinSkillsReady: Promise<void> | null = null

async function materializeBuiltinSkills(): Promise<void> {
  if (builtinSkillsReady) return builtinSkillsReady
  builtinSkillsReady = (async () => {
    const root = path.resolve(getBuiltinSkillsRoot())
    await fs.mkdir(root, { recursive: true })
    for (const skill of BUILTIN_SKILLS) {
      const dir = path.join(root, skill.slug)
      const filePath = path.join(dir, 'SKILL.md')
      const markdown = formatManagedSkillMarkdown(
        skill.name,
        skill.description,
        skill.content
      )
      await fs.mkdir(dir, { recursive: true })
      try {
        const existing = await fs.readFile(filePath, 'utf8')
        if (existing === markdown) continue
      } catch {
        // Create the missing built-in skill file below.
      }
      await fs.writeFile(filePath, markdown, 'utf8')
    }
  })().catch((error) => {
    builtinSkillsReady = null
    throw error
  })
  return builtinSkillsReady
}

function parseSkillDocument(
  raw: string
): { meta: Record<string, unknown>; body: string } | null {
  const normalized = raw.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized }
  }
  const lines = normalized.split('\n')
  let closingIndex = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === '---') {
      closingIndex = index
      break
    }
  }
  if (closingIndex < 0) {
    return { meta: {}, body: normalized }
  }
  const body = lines.slice(closingIndex + 1).join('\n')
  const header = lines.slice(1, closingIndex).join('\n')
  if (!header.trim()) return { meta: {}, body }
  try {
    const parsed = parseYaml(header) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return { meta: parsed as Record<string, unknown>, body }
  } catch {
    return null
  }
}

function readMetaString(meta: Record<string, unknown>, key: string): string {
  const value = meta[key]
  if (typeof value === 'string') return normalizeDescription(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function extractDescriptionFromBody(body: string): string {
  for (const rawLine of body.split('\n')) {
    const line = rawLine
      .trim()
      .replace(/^[-*+]\s+/, '')
      .replace(/^#+\s*/, '')
      .replace(/[`*_~]/g, '')
    if (!line) continue
    return normalizeDescription(line).slice(0, 280)
  }
  return ''
}

async function parseSkillFile(
  skillDir: string,
  filePath: string
): Promise<ParsedSkillFile | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const document = parseSkillDocument(raw)
    if (!document) return null
    const name =
      readMetaString(document.meta, 'name') ||
      normalizeDescription(path.basename(skillDir))
    const description =
      readMetaString(document.meta, 'description') ||
      extractDescriptionFromBody(document.body)
    return { name, description }
  } catch {
    return null
  }
}

async function directoryExists(targetPath: string): Promise<boolean> {
  try {
    return (await fs.stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

interface SkillDirectoryEntry {
  name: string
  isFile(): boolean
  isSymbolicLink(): boolean
}

function findSkillFileName(entries: readonly SkillDirectoryEntry[]): string | null {
  const exact = entries.find(
    (entry) =>
      (entry.isFile() || entry.isSymbolicLink()) && entry.name === 'SKILL.md'
  )
  if (exact) return exact.name
  const compatible = entries.find(
    (entry) =>
      (entry.isFile() || entry.isSymbolicLink()) &&
      entry.name.toLowerCase() === 'skill.md'
  )
  return compatible?.name ?? null
}

async function discoverSkillDirs(
  rootPath: string
): Promise<Array<{ dir: string; filePath: string }>> {
  const found: Array<{ dir: string; filePath: string }> = []
  const visitedDirs = new Set<string>()

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_SCANNED_SKILLS) return
    let realDir: string
    let dirStats: Awaited<ReturnType<typeof fs.stat>>
    try {
      realDir = await fs.realpath(currentDir)
      dirStats = await fs.stat(realDir)
      if (!dirStats.isDirectory()) return
    } catch {
      return
    }
    const dirIdentity = createFileIdentity(dirStats, realDir)
    if (visitedDirs.has(dirIdentity)) return
    visitedDirs.add(dirIdentity)

    let entries
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    const skillFileName = findSkillFileName(entries)
    if (skillFileName) {
      found.push({
        dir: path.resolve(currentDir),
        filePath: path.join(currentDir, skillFileName)
      })
      return
    }
    if (depth >= MAX_SCAN_DEPTH) return

    const childDirs: string[] = []
    for (const entry of entries) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue
      let isDirectory = entry.isDirectory()
      if (!isDirectory && entry.isSymbolicLink()) {
        try {
          isDirectory = (
            await fs.stat(path.join(currentDir, entry.name))
          ).isDirectory()
        } catch {
          isDirectory = false
        }
      }
      if (isDirectory) childDirs.push(entry.name)
    }
    childDirs.sort((left, right) => left.localeCompare(right, 'zh-CN'))
    for (const childDir of childDirs) {
      await walk(path.join(currentDir, childDir), depth + 1)
      if (found.length >= MAX_SCANNED_SKILLS) return
    }
  }

  await walk(path.resolve(rootPath), 0)
  return found
}

async function inspectSkillCandidate(
  dirPath: string,
  filePath: string
): Promise<InspectedSkillFile | null> {
  const resolvedDir = path.resolve(dirPath)
  try {
    const realFilePath = await fs.realpath(filePath)
    const stats = await fs.stat(realFilePath)
    if (!stats.isFile()) return null
    const parsed = await parseSkillFile(resolvedDir, realFilePath)
    if (!parsed) return null
    const realDir = await fs.realpath(resolvedDir)
    const identity = createFileIdentity(stats, realFilePath)
    return {
      identity,
      id: createSkillId(identity),
      dir: resolvedDir,
      realDir,
      filePath: path.join(resolvedDir, path.basename(filePath)),
      realFilePath,
      parsed
    }
  } catch {
    return null
  }
}

async function resolveSkillFromDirectory(
  dirPath: string
): Promise<InspectedSkillFile | null> {
  try {
    const resolved = path.resolve(dirPath)
    const stats = await fs.stat(resolved)
    if (!stats.isDirectory()) return null
    const entries = await fs.readdir(resolved, { withFileTypes: true })
    const skillFileName = findSkillFileName(entries)
    if (!skillFileName) return null
    return inspectSkillCandidate(resolved, path.join(resolved, skillFileName))
  } catch {
    return null
  }
}

async function resolveReferenceSkill(
  rawPath: string
): Promise<InspectedSkillFile | null> {
  try {
    const resolved = path.resolve(rawPath)
    const stats = await fs.stat(resolved)
    if (stats.isFile()) {
      if (path.basename(resolved).toLowerCase() !== 'skill.md') return null
      return inspectSkillCandidate(path.dirname(resolved), resolved)
    }
    if (stats.isDirectory()) return resolveSkillFromDirectory(resolved)
    return null
  } catch {
    return null
  }
}

function getBaseRootDefinitions(settings: AppSettings): SkillRootDefinition[] {
  const home = os.homedir()
  return [
    { path: getBuiltinSkillsRoot(), label: translate(SOURCE_LABELS.builtin), source: 'builtin' },
    { path: getManagedSkillsRoot(), label: translate(SOURCE_LABELS.ggterm), source: 'ggterm' },
    { path: path.join(home, '.codex', 'skills'), label: 'Codex', source: 'codex' },
    { path: path.join(home, '.claude', 'skills'), label: 'Claude', source: 'claude' },
    { path: path.join(home, '.agents', 'skills'), label: 'Agents', source: 'agents' },
    { path: path.join(home, '.cursor', 'skills'), label: 'Cursor', source: 'cursor' },
    {
      path: path.join(home, '.config', 'opencode', 'skills'),
      label: 'OpenCode',
      source: 'opencode'
    },
    ...(settings.skillDirectories ?? []).map((directory) => ({
      path: path.resolve(directory),
      label: translate(SOURCE_LABELS.custom),
      source: 'custom' as const
    }))
  ]
}

interface ResolvedSkillCatalog {
  skills: SkillDescriptor[]
  roots: SkillScanRoot[]
  references: SkillReference[]
}

async function resolveSkillCatalog(
  settings: AppSettings
): Promise<ResolvedSkillCatalog> {
  await materializeBuiltinSkills()
  const skillsByIdentity = new Map<string, LocatedSkill>()
  const roots: SkillScanRoot[] = []
  const importedRoots: SkillScanRoot[] = []
  const seenRootDirs = new Set<string>()

  for (const root of getBaseRootDefinitions(settings)) {
    let exists = await directoryExists(root.path)
    let rootIdentity: string | null = null
    if (exists) {
      try {
        const realRoot = await fs.realpath(root.path)
        const rootStats = await fs.stat(realRoot)
        rootIdentity = createFileIdentity(rootStats, realRoot)
      } catch {
        exists = false
      }
    }
    if (rootIdentity) {
      if (seenRootDirs.has(rootIdentity)) continue
      seenRootDirs.add(rootIdentity)
    }

    const discovered = exists ? await discoverSkillDirs(root.path) : []
    const seenInRoot = new Set<string>()
    let skillCount = 0
    for (const item of discovered) {
      const inspected = await inspectSkillCandidate(item.dir, item.filePath)
      if (!inspected || seenInRoot.has(inspected.identity)) continue
      seenInRoot.add(inspected.identity)
      skillCount += 1
      if (!skillsByIdentity.has(inspected.identity)) {
        skillsByIdentity.set(inspected.identity, { ...inspected, root })
      }
    }
    roots.push({
      path: root.path,
      label: root.label,
      source: root.source,
      exists,
      skillCount
    })
  }

  const referenceStates = new Map<string, boolean>()
  for (const reference of settings.skills ?? []) {
    if (!reference || typeof reference.path !== 'string') continue
    const inspected = await resolveReferenceSkill(reference.path)
    if (!inspected) continue
    let skill = skillsByIdentity.get(inspected.identity)
    if (!skill) {
      const importedRoot: SkillRootDefinition = {
        path: inspected.dir,
        label: translate(SOURCE_LABELS.imported),
        source: 'imported'
      }
      skill = { ...inspected, root: importedRoot }
      skillsByIdentity.set(inspected.identity, skill)
      importedRoots.push({
        path: importedRoot.path,
        label: importedRoot.label,
        source: importedRoot.source,
        exists: true,
        skillCount: 1
      })
    }
    referenceStates.set(skill.identity, Boolean(reference.enabled))
  }

  const skills: SkillDescriptor[] = Array.from(skillsByIdentity.values()).map(
    (skill) => {
      const imported = referenceStates.has(skill.identity)
      return {
        id: skill.id,
        name: skill.parsed.name,
        description: skill.parsed.description,
        path: skill.dir,
        filePath: skill.filePath,
        rootPath: skill.root.path,
        source: skill.root.source,
        sourceLabel: skill.root.label,
        imported,
        enabled: imported && referenceStates.get(skill.identity) === true,
        managed: skill.root.source === 'ggterm'
      }
    }
  )
  skills.sort((left, right) => {
      if (left.imported !== right.imported) return left.imported ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
  })

  const references = Array.from(skillsByIdentity.values())
    .filter((skill) => referenceStates.has(skill.identity))
    .map((skill) => ({
      path: skill.dir,
      enabled: referenceStates.get(skill.identity) === true
    }))

  return { skills, roots: [...roots, ...importedRoots], references }
}

export async function scanSkills(settings: AppSettings): Promise<SkillScanResult> {
  try {
    const catalog = await resolveSkillCatalog(settings)
    return { ok: true, skills: catalog.skills, roots: catalog.roots }
  } catch (error) {
    return {
      ok: false,
      skills: [],
      roots: [],
      error: error instanceof Error ? error.message : translate("扫描技能目录失败")
    }
  }
}

export async function getEnabledSkills(settings: AppSettings): Promise<SkillDescriptor[]> {
  const catalog = await resolveSkillCatalog(settings)
  return catalog.skills.filter((skill) => skill.imported && skill.enabled)
}

export async function normalizeSkillReferencesForStorage(
  settings: AppSettings
): Promise<SkillReference[]> {
  const catalog = await resolveSkillCatalog(settings)
  return catalog.references
}

export async function seedBuiltinSkills(store: {
  getSettings: () => AppSettings
  saveSettings: (patch: Partial<AppSettings>) => AppSettings
}): Promise<void> {
  await materializeBuiltinSkills()
  const settings = store.getSettings()
  const currentVersion = settings.builtinSkillsVersion ?? 0
  const root = path.resolve(getBuiltinSkillsRoot())
  const candidateReferences: SkillReference[] = [...(settings.skills ?? [])]
  for (const skill of BUILTIN_SKILLS) {
    if ((skill.sinceVersion ?? 1) <= currentVersion) continue
    candidateReferences.push({
      path: path.join(root, skill.slug),
      enabled: true
    })
  }
  const catalog = await resolveSkillCatalog({
    ...settings,
    skills: candidateReferences
  })
  const next = catalog.references
  const changed = JSON.stringify(settings.skills ?? []) !== JSON.stringify(next)
  if (currentVersion >= BUILTIN_SKILLS_VERSION && !changed) return
  store.saveSettings({
    skills: next,
    builtinSkillsVersion: BUILTIN_SKILLS_VERSION
  })
}

export function formatEnabledSkillLines(skills: readonly SkillDescriptor[]): string[] {
  if (skills.length === 0) return [translate("- 已启用技能：无")]
  return [
    translate("- 已启用技能（按 description 判断是否匹配；匹配后调用 skill_read，并传入方括号中的 skillId 加载完整 SKILL.md；需要技能内 references/scripts/assets 时再传 file 相对路径）："),
    ...skills.slice(0, 40).map((skill) => {
      const description = normalizeDescription(skill.description) || translate("（无描述）")
      return `  - [${skill.id}] ${skill.name}: ${description}`
    })
  ]
}

function validateManagedSkillInput(input: SkillCreateInput):
  | { ok: true; name: string; description: string; content: string }
  | { ok: false; error: string } {
  const name = normalizeDescription(input.name)
  const description = normalizeDescription(input.description)
  const content = input.content.replace(/\r\n?/g, '\n').trim()
  if (!name) return { ok: false, error: translate("请填写技能名称") }
  if (name.length > MAX_SKILL_NAME_CHARS) {
    return { ok: false, error: translate("技能名称不能超过 {0} 个字符", { 0: MAX_SKILL_NAME_CHARS }) }
  }
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    return {
      ok: false,
      error: translate("技能描述不能超过 {0} 个字符", { 0: MAX_SKILL_DESCRIPTION_CHARS })
    }
  }
  if (!content) return { ok: false, error: translate("请填写 SKILL.md 内容") }
  if (content.length > MAX_SKILL_CONTENT_CHARS) {
    return {
      ok: false,
      error: translate("SKILL.md 内容不能超过 {0} 个字符", { 0: MAX_SKILL_CONTENT_CHARS })
    }
  }
  return { ok: true, name, description, content }
}

function formatManagedSkillMarkdown(
  name: string,
  description: string,
  content: string
): string {
  return [
    '---',
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    content,
    ''
  ].join('\n')
}

function buildManagedSkillSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || 'skill'
}

async function createUniqueManagedSkillDir(name: string): Promise<string> {
  const root = path.resolve(getManagedSkillsRoot())
  await fs.mkdir(root, { recursive: true })
  const base = buildManagedSkillSlug(name)
  for (let index = 1; index < 1000; index += 1) {
    const candidate = path.join(root, index === 1 ? base : `${base}-${index}`)
    try {
      await fs.access(candidate)
    } catch {
      return candidate
    }
  }
  throw new Error(translate("无法创建不重复的技能目录"))
}

async function resolveManagedSkillDir(
  rawPath: string
): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
  const root = path.resolve(getManagedSkillsRoot())
  const dir = path.resolve(rawPath)
  try {
    const [realRoot, realDir] = await Promise.all([fs.realpath(root), fs.realpath(dir)])
    const [rootStats, parentStats] = await Promise.all([
      fs.stat(realRoot),
      fs.stat(path.dirname(realDir))
    ])
    if (
      createFileIdentity(rootStats, realRoot) !==
      createFileIdentity(parentStats, path.dirname(realDir))
    ) {
      return { ok: false, error: translate("技能目录必须位于应用技能目录内部") }
    }
    return { ok: true, dir: realDir }
  } catch {
    return { ok: false, error: translate("技能不存在或目录已被移除") }
  }
}

export async function readManagedSkill(rawPath: string): Promise<SkillEditResult> {
  const resolved = await resolveManagedSkillDir(rawPath)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  try {
    const filePath = path.join(resolved.dir, 'SKILL.md')
    const raw = await fs.readFile(filePath, 'utf8')
    const document = parseSkillDocument(raw)
    if (!document) {
      return { ok: false, error: translate("SKILL.md 的 YAML frontmatter 格式无效") }
    }
    return {
      ok: true,
      path: resolved.dir,
      name: readMetaString(document.meta, 'name') || path.basename(resolved.dir),
      description:
        readMetaString(document.meta, 'description') ||
        extractDescriptionFromBody(document.body),
      content: document.body.replace(/\r\n?/g, '\n').trim()
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("读取技能文件失败")
    }
  }
}

export async function createManagedSkill(
  input: SkillCreateInput
): Promise<SkillMutationResult> {
  const validated = validateManagedSkillInput(input)
  if (!validated.ok) return { ok: false, error: validated.error }
  try {
    const dir = await createUniqueManagedSkillDir(validated.name)
    await fs.mkdir(dir)
    await fs.writeFile(
      path.join(dir, 'SKILL.md'),
      formatManagedSkillMarkdown(
        validated.name,
        validated.description,
        validated.content
      ),
      'utf8'
    )
    return { ok: true, path: dir }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("创建技能失败")
    }
  }
}

export async function updateManagedSkill(
  input: SkillUpdateInput
): Promise<SkillMutationResult> {
  const validated = validateManagedSkillInput(input)
  if (!validated.ok) return { ok: false, error: validated.error }
  const resolved = await resolveManagedSkillDir(input.path)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  try {
    const filePath = path.join(resolved.dir, 'SKILL.md')
    await fs.access(filePath)
    await fs.writeFile(
      filePath,
      formatManagedSkillMarkdown(
        validated.name,
        validated.description,
        validated.content
      ),
      'utf8'
    )
    return { ok: true, path: resolved.dir }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("保存技能失败")
    }
  }
}

function normalizeRepositoryUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error(translate("仓库地址无效"))
  }
  if (url.protocol !== 'https:') {
    throw new Error(translate("仅支持 HTTPS Git 仓库地址"))
  }
  if (url.username || url.password) {
    throw new Error(translate("仓库地址不能包含账号或令牌"))
  }
  return url.toString()
}

function normalizeRepositoryRef(raw?: string): string | undefined {
  const ref = raw?.trim()
  if (!ref) return undefined
  if (ref.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(ref)) {
    throw new Error(translate("分支或标签名称不合法"))
  }
  return ref
}

function normalizeRepositorySubpath(raw?: string): string {
  const value = raw?.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') ?? ''
  if (!value || value === '.') return ''
  if (value.split('/').some((segment) => segment === '..')) {
    throw new Error(translate("技能目录必须位于仓库内部"))
  }
  return value
}

async function cloneRepository(
  repoUrl: string,
  ref: string | undefined,
  abortSignal?: AbortSignal
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const tempRoot = createRandomResourceTempDir('ggterm-skill-repo')
  const dir = path.join(tempRoot, 'repo')
  const args = ['clone', '--depth', '1', '--single-branch']
  if (ref) args.push('--branch', ref)
  args.push(repoUrl, dir)
  try {
    await execFileAsync('git', args, {
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      ...(abortSignal ? { signal: abortSignal } : {})
    })
  } catch (error) {
    await fs.rm(tempRoot, { recursive: true, force: true })
    if (abortSignal?.aborted) throw new Error(translate("导入已中止"))
    const message = errorMessage(error)
    const detail = message
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-2)
      .join(' ')
      .slice(0, 320)
    throw new Error(detail ? translate("克隆仓库失败：{0}", { 0: detail }) : translate("克隆仓库失败，请检查地址或网络"))
  }
  return {
    dir,
    cleanup: () => fs.rm(tempRoot, { recursive: true, force: true })
  }
}

async function copySkillDirectory(sourceDir: string, destinationDir: string): Promise<void> {
  let fileCount = 0
  let totalBytes = 0
  const copy = async (source: string, destination: string): Promise<void> => {
    await fs.mkdir(destination, { recursive: true })
    const entries = await fs.readdir(source, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const sourcePath = path.join(source, entry.name)
      const destinationPath = path.join(destination, entry.name)
      const stats = await fs.lstat(sourcePath)
      if (stats.isSymbolicLink()) continue
      if (stats.isDirectory()) {
        await copy(sourcePath, destinationPath)
        continue
      }
      if (!stats.isFile()) continue
      fileCount += 1
      totalBytes += stats.size
      if (fileCount > MAX_IMPORTED_SKILL_FILES) {
        throw new Error(translate("技能文件数量超过上限（{0}）", { 0: MAX_IMPORTED_SKILL_FILES }))
      }
      if (totalBytes > MAX_IMPORTED_SKILL_BYTES) {
        throw new Error(translate("技能目录总大小超过 10MB 上限"))
      }
      await fs.copyFile(sourcePath, destinationPath)
      await fs.chmod(destinationPath, stats.mode & 0o777)
    }
  }
  await copy(sourceDir, destinationDir)
}

export async function installSkillFromRepository(input: {
  repoUrl: string
  path?: string
  ref?: string
  abortSignal?: AbortSignal
}): Promise<SkillRepoInstallResult> {
  try {
    const repoUrl = normalizeRepositoryUrl(input.repoUrl)
    const ref = normalizeRepositoryRef(input.ref)
    const requestedPath = normalizeRepositorySubpath(input.path)
    const cloned = await cloneRepository(repoUrl, ref, input.abortSignal)
    try {
      const repoRoot = await fs.realpath(cloned.dir)
      const candidates: Array<{
        dir: string
        filePath: string
        parsed: ParsedSkillFile
      }> = []

      if (requestedPath) {
        const target = path.resolve(repoRoot, requestedPath)
        if (!isPathInside(repoRoot, target)) {
          return { ok: false, error: translate("技能目录必须位于仓库内部") }
        }
        try {
          const realTarget = await fs.realpath(target)
          if (!isPathInside(repoRoot, realTarget)) {
            return { ok: false, error: translate("技能目录必须位于仓库内部") }
          }
          const inspected = await resolveSkillFromDirectory(realTarget)
          if (!inspected) {
            return { ok: false, error: translate("指定目录中未找到有效的 SKILL.md") }
          }
          candidates.push({
            dir: inspected.dir,
            filePath: inspected.filePath,
            parsed: inspected.parsed
          })
        } catch {
          return { ok: false, error: translate("指定的技能目录不存在或缺少 SKILL.md") }
        }
      } else {
        const rootFilePath = path.join(repoRoot, 'SKILL.md')
        const rootParsed = await parseSkillFile(repoRoot, rootFilePath)
        if (rootParsed) {
          candidates.push({ dir: repoRoot, filePath: rootFilePath, parsed: rootParsed })
        } else {
          const discovered = await discoverSkillDirs(repoRoot)
          for (const item of discovered) {
            const parsed = await parseSkillFile(item.dir, item.filePath)
            if (parsed) {
              candidates.push({ ...item, parsed })
            }
          }
        }
      }

      if (candidates.length === 0) {
        return { ok: false, error: translate("仓库中未找到包含 SKILL.md 的技能") }
      }
      if (candidates.length > 1) {
        return {
          ok: true,
          installed: false,
          available: candidates.slice(0, 50).map((item) => ({
            path: path.relative(repoRoot, item.dir).replace(/\\/g, '/'),
            name: item.parsed.name,
            description: item.parsed.description
          }))
        }
      }

      const selected = candidates[0]!
      const destination = await createUniqueManagedSkillDir(selected.parsed.name)
      try {
        await copySkillDirectory(selected.dir, destination)
      } catch (error) {
        await fs.rm(destination, { recursive: true, force: true })
        return {
          ok: false,
          error: error instanceof Error ? error.message : translate("复制技能文件失败")
        }
      }
      return {
        ok: true,
        installed: true,
        path: destination,
        name: selected.parsed.name,
        description: selected.parsed.description
      }
    } finally {
      await cloned.cleanup()
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("导入技能失败")
    }
  }
}

export async function readSkillContent(
  settings: AppSettings,
  identifier: string,
  relativeFile?: string
): Promise<SkillReadResult> {
  const query = identifier.trim()
  if (!query) return { ok: false, error: translate("请指定 skillId 或技能名称") }

  const skills = await getEnabledSkills(settings)
  const byId = skills.find((skill) => skill.id === query)
  const matches = byId
    ? [byId]
    : skills.filter((skill) => skill.name.toLowerCase() === query.toLowerCase())
  if (matches.length === 0) {
    return { ok: false, error: translate("未找到已启用技能：{0}", { 0: query }) }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: translate("存在多个同名技能「{0}」，请改用 skillId", { 0: query })
    }
  }

  const skill = matches[0]!
  const requestedFile = relativeFile?.trim()

  try {
    const realSkillDir = await fs.realpath(skill.path)
    const candidate = requestedFile
      ? path.resolve(realSkillDir, requestedFile)
      : await fs.realpath(skill.filePath)
    if (!isPathInside(realSkillDir, candidate)) {
      return { ok: false, error: translate("文件路径必须位于技能目录内部") }
    }
    const realCandidate = await fs.realpath(candidate)
    if (!isPathInside(realSkillDir, realCandidate)) {
      return { ok: false, error: translate("文件路径必须位于技能目录内部") }
    }
    const stats = await fs.stat(realCandidate)
    if (!stats.isFile()) {
      return { ok: false, error: translate("目标不是可读取的文件") }
    }
    const raw = await fs.readFile(realCandidate, 'utf8')
    const content =
      raw.length > MAX_SKILL_READ_CHARS
        ? translate("{0}\n\n...[内容过长，已截断，共 {1} 字符]", { 0: raw.slice(0, MAX_SKILL_READ_CHARS), 1: raw.length })
        : raw
    return {
      ok: true,
      skillId: skill.id,
      name: skill.name,
      path: requestedFile ? realCandidate : skill.filePath,
      directory: skill.path,
      content
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : translate("读取技能文件失败")
    }
  }
}
