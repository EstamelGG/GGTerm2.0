import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import { errorMessage } from '@shared/error-message'
import type {
  AppSettings,
  SkillCreateInput,
  SkillDescriptor,
  SkillEditResult,
  SkillMutationResult,
  SkillScanResult,
  SkillScanRoot,
  SkillSourceKind,
  SkillUpdateInput
} from '@shared/types'
import { BUILTIN_SKILLS, BUILTIN_SKILLS_VERSION } from './builtin-skills'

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
  ggterm: 'GGTerm',
  builtin: '内置',
  custom: '自定义',
  imported: '已引用'
}

export interface SkillReadResult {
  ok: boolean
  name?: string
  path?: string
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

function normalizePathKey(input: string): string {
  const resolved = path.resolve(input.trim())
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isWithinDirectory(targetPath: string, directoryPath: string): boolean {
  const target = normalizePathKey(targetPath)
  const root = normalizePathKey(directoryPath)
  return target === root || target.startsWith(`${root}${path.sep}`)
}

function normalizeDescription(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function getManagedSkillsRoot(): string {
  return path.join(app.getPath('userData'), 'skills')
}

export function getBuiltinSkillsRoot(): string {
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

function parseFrontmatter(raw: string): {
  meta: Record<string, string>
  body: string
} {
  const normalized = raw.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized }
  }
  const endIndex = normalized.indexOf('\n---', 4)
  if (endIndex < 0) {
    return { meta: {}, body: normalized }
  }
  const header = normalized.slice(4, endIndex)
  const body = normalized.slice(endIndex + 4).replace(/^\n/, '')
  const lines = header.split('\n')
  const meta: Record<string, string> = {}

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const match = line.match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/)
    if (!match) continue
    const key = (match[1] ?? '').toLowerCase()
    const rawValue = (match[2] ?? '').trim()
    if (!rawValue) continue

    if (rawValue === '>' || rawValue === '|' || rawValue === '>-' || rawValue === '|-') {
      const blockLines: string[] = []
      while (index + 1 < lines.length) {
        const nextLine = lines[index + 1] ?? ''
        if (!nextLine.trim()) {
          blockLines.push('')
          index += 1
          continue
        }
        if (!/^\s+/.test(nextLine)) break
        blockLines.push(nextLine.replace(/^\s+/, ''))
        index += 1
      }
      const separator = rawValue.startsWith('|') ? '\n' : ' '
      meta[key] = blockLines.join(separator).trim()
      continue
    }

    let value = rawValue
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
      } else {
        value = value.replace(/''/g, "'")
      }
    }
    meta[key] = value.trim()
  }

  return { meta, body }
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
    const { meta, body } = parseFrontmatter(raw)
    const name = normalizeDescription(meta.name ?? '') || path.basename(skillDir)
    const description =
      normalizeDescription(meta.description ?? '') || extractDescriptionFromBody(body)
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

async function discoverSkillDirs(rootPath: string): Promise<Array<{ dir: string; filePath: string }>> {
  const found: Array<{ dir: string; filePath: string }> = []

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_SCANNED_SKILLS) return
    let entries
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    const skillFile = entries.find(
      (entry) => entry.isFile() && entry.name.toLowerCase() === 'skill.md'
    )
    if (skillFile) {
      found.push({ dir: currentDir, filePath: path.join(currentDir, skillFile.name) })
      return
    }
    if (depth >= MAX_SCAN_DEPTH) return

    const childDirs = entries
      .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
    for (const entry of childDirs) {
      await walk(path.join(currentDir, entry.name), depth + 1)
      if (found.length >= MAX_SCANNED_SKILLS) return
    }
  }

  await walk(rootPath, 0)
  return found
}

function getRootDefinitions(settings: AppSettings): SkillRootDefinition[] {
  const home = os.homedir()
  const definitions: SkillRootDefinition[] = [
    { path: getBuiltinSkillsRoot(), label: SOURCE_LABELS.builtin, source: 'builtin' },
    { path: getManagedSkillsRoot(), label: SOURCE_LABELS.ggterm, source: 'ggterm' },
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
      label: SOURCE_LABELS.custom,
      source: 'custom' as const
    }))
  ]

  for (const reference of settings.skills ?? []) {
    const resolved = path.resolve(reference.path)
    const covered = definitions.some((definition) =>
      isWithinDirectory(resolved, definition.path)
    )
    if (!covered) {
      definitions.push({
        path: resolved,
        label: SOURCE_LABELS.imported,
        source: 'imported'
      })
    }
  }

  const seen = new Set<string>()
  return definitions.filter((definition) => {
    const key = normalizePathKey(definition.path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function buildSkillDescriptor(
  skillDir: string,
  filePath: string,
  parsed: ParsedSkillFile,
  root: SkillRootDefinition,
  reference: { enabled: boolean } | undefined
): SkillDescriptor {
  const normalizedDir = path.resolve(skillDir)
  return {
    id: normalizedDir,
    name: parsed.name,
    description: parsed.description,
    path: normalizedDir,
    filePath,
    rootPath: root.path,
    source: root.source,
    sourceLabel: root.label,
    imported: Boolean(reference),
    enabled: Boolean(reference?.enabled),
    managed: root.source === 'ggterm'
  }
}

export async function scanSkills(settings: AppSettings): Promise<SkillScanResult> {
  try {
    await materializeBuiltinSkills()
    const rootsDefinitions = getRootDefinitions(settings)
    const referenceMap = new Map(
      (settings.skills ?? []).map((reference) => [
        normalizePathKey(reference.path),
        { enabled: reference.enabled }
      ])
    )
    const roots: SkillScanRoot[] = []
    const skillsByPath = new Map<string, SkillDescriptor>()

    for (const root of rootsDefinitions) {
      const exists = await directoryExists(root.path)
      const discovered = exists ? await discoverSkillDirs(root.path) : []
      roots.push({
        path: root.path,
        label: root.label,
        source: root.source,
        exists,
        skillCount: discovered.length
      })

      for (const item of discovered) {
        const key = normalizePathKey(item.dir)
        if (skillsByPath.has(key)) continue
        const parsed = await parseSkillFile(item.dir, item.filePath)
        if (!parsed) continue
        const reference = referenceMap.get(key)
        skillsByPath.set(
          key,
          buildSkillDescriptor(item.dir, item.filePath, parsed, root, reference)
        )
      }
    }

    const skills = Array.from(skillsByPath.values()).sort((left, right) => {
      if (left.imported !== right.imported) return left.imported ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
    })

    return { ok: true, skills, roots }
  } catch (error) {
    return {
      ok: false,
      skills: [],
      roots: [],
      error: error instanceof Error ? error.message : '扫描技能目录失败'
    }
  }
}

export async function getEnabledSkills(settings: AppSettings): Promise<SkillDescriptor[]> {
  await materializeBuiltinSkills()
  const skills: SkillDescriptor[] = []
  const seen = new Set<string>()
  for (const reference of settings.skills ?? []) {
    if (!reference.enabled) continue
    const skillDir = path.resolve(reference.path)
    const key = normalizePathKey(skillDir)
    if (seen.has(key)) continue
    const filePath = path.join(skillDir, 'SKILL.md')
    const parsed = await parseSkillFile(skillDir, filePath)
    if (!parsed) continue
    const builtin = isWithinDirectory(skillDir, getBuiltinSkillsRoot())
    const managed = !builtin && isWithinDirectory(skillDir, getManagedSkillsRoot())
    seen.add(key)
    skills.push({
      id: skillDir,
      name: parsed.name,
      description: parsed.description,
      path: skillDir,
      filePath,
      rootPath: path.dirname(skillDir),
      source: builtin ? 'builtin' : managed ? 'ggterm' : 'imported',
      sourceLabel: builtin
        ? SOURCE_LABELS.builtin
        : managed
          ? SOURCE_LABELS.ggterm
          : SOURCE_LABELS.imported,
      imported: true,
      enabled: true,
      managed
    })
  }
  return skills.sort((left, right) =>
    left.name.localeCompare(right.name, 'zh-CN', { sensitivity: 'base' })
  )
}

export async function seedBuiltinSkills(store: {
  getSettings: () => AppSettings
  saveSettings: (patch: Partial<AppSettings>) => AppSettings
}): Promise<void> {
  await materializeBuiltinSkills()
  const settings = store.getSettings()
  const currentVersion = settings.builtinSkillsVersion ?? 0
  if (currentVersion >= BUILTIN_SKILLS_VERSION) return
  const root = path.resolve(getBuiltinSkillsRoot())
  const existing = settings.skills ?? []
  const existingKeys = new Set(existing.map((item) => normalizePathKey(item.path)))
  const next = [...existing]
  for (const skill of BUILTIN_SKILLS) {
    if ((skill.sinceVersion ?? 1) <= currentVersion) continue
    const skillDir = path.join(root, skill.slug)
    if (existingKeys.has(normalizePathKey(skillDir))) continue
    existingKeys.add(normalizePathKey(skillDir))
    next.push({ path: skillDir, enabled: true })
  }
  store.saveSettings({
    skills: next,
    builtinSkillsVersion: BUILTIN_SKILLS_VERSION
  })
}

export function formatEnabledSkillLines(skills: readonly SkillDescriptor[]): string[] {
  if (skills.length === 0) return ['- 已启用技能：无']
  return [
    '- 已启用技能（任务匹配描述时先调用 skill_read 读取其完整 SKILL.md；可用 file 参数读取技能目录内 references/scripts 等相对文件）：',
    ...skills.slice(0, 40).map((skill) => {
      const description = normalizeDescription(skill.description) || '（无描述）'
      return `  - ${skill.name}: ${description}（路径：${skill.path}）`
    })
  ]
}

function validateManagedSkillInput(input: SkillCreateInput):
  | { ok: true; name: string; description: string; content: string }
  | { ok: false; error: string } {
  const name = normalizeDescription(input.name)
  const description = normalizeDescription(input.description)
  const content = input.content.replace(/\r\n?/g, '\n').trim()
  if (!name) return { ok: false, error: '请填写技能名称' }
  if (name.length > MAX_SKILL_NAME_CHARS) {
    return { ok: false, error: `技能名称不能超过 ${MAX_SKILL_NAME_CHARS} 个字符` }
  }
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    return {
      ok: false,
      error: `技能描述不能超过 ${MAX_SKILL_DESCRIPTION_CHARS} 个字符`
    }
  }
  if (!content) return { ok: false, error: '请填写 SKILL.md 内容' }
  if (content.length > MAX_SKILL_CONTENT_CHARS) {
    return {
      ok: false,
      error: `SKILL.md 内容不能超过 ${MAX_SKILL_CONTENT_CHARS} 个字符`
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
  throw new Error('无法创建不重复的技能目录')
}

async function resolveManagedSkillDir(
  rawPath: string
): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
  const root = path.resolve(getManagedSkillsRoot())
  const dir = path.resolve(rawPath)
  if (path.dirname(dir) !== root) {
    return { ok: false, error: '只能编辑应用内创建的本地技能' }
  }
  try {
    const [realRoot, realDir] = await Promise.all([fs.realpath(root), fs.realpath(dir)])
    if (path.dirname(realDir) !== realRoot) {
      return { ok: false, error: '技能目录必须位于应用技能目录内部' }
    }
    return { ok: true, dir: realDir }
  } catch {
    return { ok: false, error: '技能不存在或目录已被移除' }
  }
}

export async function readManagedSkill(rawPath: string): Promise<SkillEditResult> {
  const resolved = await resolveManagedSkillDir(rawPath)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  try {
    const filePath = path.join(resolved.dir, 'SKILL.md')
    const raw = await fs.readFile(filePath, 'utf8')
    const { meta, body } = parseFrontmatter(raw)
    return {
      ok: true,
      path: resolved.dir,
      name: normalizeDescription(meta.name ?? '') || path.basename(resolved.dir),
      description:
        normalizeDescription(meta.description ?? '') || extractDescriptionFromBody(body),
      content: body.replace(/\r\n?/g, '\n').trim()
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '读取技能文件失败'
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
      error: error instanceof Error ? error.message : '创建技能失败'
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
      error: error instanceof Error ? error.message : '保存技能失败'
    }
  }
}

function normalizeRepositoryUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('仓库地址无效')
  }
  if (url.protocol !== 'https:') {
    throw new Error('仅支持 HTTPS Git 仓库地址')
  }
  if (url.username || url.password) {
    throw new Error('仓库地址不能包含账号或令牌')
  }
  return url.toString()
}

function normalizeRepositoryRef(raw?: string): string | undefined {
  const ref = raw?.trim()
  if (!ref) return undefined
  if (ref.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(ref)) {
    throw new Error('分支或标签名称不合法')
  }
  return ref
}

function normalizeRepositorySubpath(raw?: string): string {
  const value = raw?.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') ?? ''
  if (!value || value === '.') return ''
  if (value.split('/').some((segment) => segment === '..')) {
    throw new Error('技能目录必须位于仓库内部')
  }
  return value
}

async function cloneRepository(
  repoUrl: string,
  ref: string | undefined,
  abortSignal?: AbortSignal
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ggterm-skill-repo-'))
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
    if (abortSignal?.aborted) throw new Error('导入已中止')
    const message = errorMessage(error)
    const detail = message
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-2)
      .join(' ')
      .slice(0, 320)
    throw new Error(detail ? `克隆仓库失败：${detail}` : '克隆仓库失败，请检查地址或网络')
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
        throw new Error(`技能文件数量超过上限（${MAX_IMPORTED_SKILL_FILES}）`)
      }
      if (totalBytes > MAX_IMPORTED_SKILL_BYTES) {
        throw new Error('技能目录总大小超过 10MB 上限')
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
        if (!isWithinDirectory(target, repoRoot)) {
          return { ok: false, error: '技能目录必须位于仓库内部' }
        }
        try {
          const realTarget = await fs.realpath(target)
          if (!isWithinDirectory(realTarget, repoRoot)) {
            return { ok: false, error: '技能目录必须位于仓库内部' }
          }
          const filePath = path.join(realTarget, 'SKILL.md')
          const parsed = await parseSkillFile(realTarget, filePath)
          if (!parsed) return { ok: false, error: '指定目录中未找到有效的 SKILL.md' }
          candidates.push({ dir: realTarget, filePath, parsed })
        } catch {
          return { ok: false, error: '指定的技能目录不存在或缺少 SKILL.md' }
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
        return { ok: false, error: '仓库中未找到包含 SKILL.md 的技能' }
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
          error: error instanceof Error ? error.message : '复制技能文件失败'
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
      error: error instanceof Error ? error.message : '导入技能失败'
    }
  }
}

export async function readSkillContent(
  settings: AppSettings,
  identifier: string,
  relativeFile?: string
): Promise<SkillReadResult> {
  const query = identifier.trim()
  if (!query) return { ok: false, error: '请指定技能名称或路径' }

  const skills = await getEnabledSkills(settings)
  const normalizedQuery = normalizePathKey(query)
  const byPath = skills.find((skill) => normalizePathKey(skill.path) === normalizedQuery)
  const matches = byPath
    ? [byPath]
    : skills.filter((skill) => skill.name.toLowerCase() === query.toLowerCase())
  if (matches.length === 0) {
    return { ok: false, error: `未找到已启用技能：${query}` }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `存在多个同名技能「${query}」，请改用技能完整路径`
    }
  }

  const skill = matches[0]!
  const requestedFile = relativeFile?.trim()
  const candidate = requestedFile
    ? path.resolve(skill.path, requestedFile)
    : skill.filePath
  if (!isWithinDirectory(candidate, skill.path)) {
    return { ok: false, error: '文件路径必须位于技能目录内部' }
  }

  try {
    const [realSkillDir, realCandidate] = await Promise.all([
      fs.realpath(skill.path),
      fs.realpath(candidate)
    ])
    if (!isWithinDirectory(realCandidate, realSkillDir)) {
      return { ok: false, error: '文件路径必须位于技能目录内部' }
    }
    const stats = await fs.stat(realCandidate)
    if (!stats.isFile()) {
      return { ok: false, error: '目标不是可读取的文件' }
    }
    const raw = await fs.readFile(realCandidate, 'utf8')
    const content =
      raw.length > MAX_SKILL_READ_CHARS
        ? `${raw.slice(0, MAX_SKILL_READ_CHARS)}\n\n...[内容过长，已截断，共 ${raw.length} 字符]`
        : raw
    return {
      ok: true,
      name: skill.name,
      path: requestedFile ? candidate : skill.filePath,
      content
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '读取技能文件失败'
    }
  }
}
