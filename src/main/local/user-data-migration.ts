import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import * as sqlite from 'node:sqlite'

const SHARED_SOURCE_DIR_NAME = 'ggterm'
const TARGET_DIR_NAME = 'GGTerm2'
const PRIMARY_DB_NAME = 'ggterm2.v2.db'
const LEGACY_DB_NAME = 'ggterm2.db'
const PRIMARY_DB_KEY_NAME = `${PRIMARY_DB_NAME}.key`
const LEGACY_DB_KEY_NAME = `${LEGACY_DB_NAME}.key`
const RECEIPT_VERSION = 1
const EMPTY_SETTINGS_FINGERPRINT = 'empty'
const RENAME_FALLBACK_CODES = new Set(['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP', 'EXDEV'])

export const MIGRATION_RECEIPT_FILE = '.ggterm2-user-data-migration.json'

export const MIGRATABLE_USER_DATA_ENTRIES = [
  'models-dev-catalog.json.gz',
  'browser-downloads.json',
  'skills',
  'builtin-skills',
  'resource-library'
] as const

export type SqliteBackupFunction = (
  sourceDb: sqlite.DatabaseSync,
  destinationPath: string
) => Promise<number>

export type UserDataMigrationReason =
  | 'migrated'
  | 'already-migrated'
  | 'target-has-database'
  | 'target-has-user-data'
  | 'source-missing'
  | 'source-has-no-current-data'
  | 'ambiguous-source'
  | 'migration-failed'

export interface MigrateCurrentUserDataOptions {
  appDataDir: string
  sourceDir?: string
  targetDir?: string
  now?: () => Date | number
  logger?: Pick<Console, 'info' | 'warn' | 'error'>
  backup?: SqliteBackupFunction | null
}

export interface UserDataMigrationResult {
  status: 'migrated' | 'skipped' | 'failed'
  reason: UserDataMigrationReason
  sourceDir: string | null
  targetDir: string
  copied: string[]
  skipped: string[]
  error?: string
}

export interface RecordEmptyTargetDatabaseBaselineOptions {
  targetDir: string
  now?: () => Date | number
  logger?: Pick<Console, 'info' | 'warn'>
}

interface StagedEntry {
  name: string
  kind: 'file' | 'directory'
}

type MigrationReceiptStatus = 'failed' | 'completed' | 'abandoned'

interface MigrationReceipt {
  version: 1
  status: MigrationReceiptStatus
  sourceDir: string | null
  targetDir: string
  updatedAt: number
  reason?: string
  error?: string
  copied?: string[]
  skipped?: string[]
  emptyDbAppSettingsHash?: string
}

interface TargetDatabaseInspection {
  ok: boolean
  hasUserRows: boolean
  settingsFingerprint: string | null
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function isExistingDirectory(directoryPath: string): boolean {
  try {
    return statSync(directoryPath).isDirectory()
  } catch {
    return false
  }
}

function timestampFrom(now: (() => Date | number) | undefined): number {
  const raw = now ? now() : Date.now()
  const value = raw instanceof Date ? raw.getTime() : raw
  return Number.isFinite(value) ? value : Date.now()
}

function readMigrationReceipt(targetDir: string): MigrationReceipt | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(targetDir, MIGRATION_RECEIPT_FILE), 'utf8')
    ) as Partial<MigrationReceipt> | null
    if (
      !parsed ||
      parsed.version !== RECEIPT_VERSION ||
      !['failed', 'completed', 'abandoned'].includes(String(parsed.status)) ||
      typeof parsed.targetDir !== 'string'
    ) {
      return null
    }
    return parsed as MigrationReceipt
  } catch {
    return null
  }
}

function writeMigrationReceipt(
  targetDir: string,
  receipt: MigrationReceipt,
  logger: Pick<Console, 'warn'>
): boolean {
  const receiptPath = join(targetDir, MIGRATION_RECEIPT_FILE)
  const temporaryPath = `${receiptPath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`
  try {
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(temporaryPath, JSON.stringify(receipt, null, 2), 'utf8')
    try {
      renameSync(temporaryPath, receiptPath)
    } catch (error) {
      rmSync(temporaryPath, { force: true })
      throw error
    }
    return true
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true })
    } catch {
      // Preserve the original receipt write error.
    }
    const message = error instanceof Error ? error.message : String(error)
    logger.warn(`[user-data-migration] Failed to write migration receipt: ${message}`)
    return false
  }
}

function inspectTargetDatabase(dbPath: string): TargetDatabaseInspection {
  let database: sqlite.DatabaseSync | null = null
  try {
    database = new sqlite.DatabaseSync(dbPath, { readOnly: true })
    const tables = (
      database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<Record<string, unknown>>
    )
      .map((row) => String(row.name ?? ''))
      .filter((name) => name && !name.startsWith('sqlite_'))

    for (const table of tables) {
      if (table === 'app_settings') continue
      const quotedTable = `"${table.replaceAll('"', '""')}"`
      if (database.prepare(`SELECT 1 AS present FROM ${quotedTable} LIMIT 1`).get()) {
        return { ok: true, hasUserRows: true, settingsFingerprint: null }
      }
    }

    let settingsFingerprint = EMPTY_SETTINGS_FINGERPRINT
    if (tables.includes('app_settings')) {
      const rows = database
        .prepare('SELECT key, value_json FROM app_settings ORDER BY key')
        .all()
      if (rows.length > 0) {
        settingsFingerprint = createHash('sha256')
          .update(JSON.stringify(rows))
          .digest('hex')
      }
    }
    return { ok: true, hasUserRows: false, settingsFingerprint }
  } catch {
    return { ok: false, hasUserRows: true, settingsFingerprint: null }
  } finally {
    try {
      database?.close()
    } catch {
      // Ignore close failures in inspection.
    }
  }
}

function isRetrySafeTargetDatabase(
  inspection: TargetDatabaseInspection,
  baselineHash: string | undefined
): boolean {
  if (!inspection.ok || inspection.hasUserRows) return false
  if (inspection.settingsFingerprint === EMPTY_SETTINGS_FINGERPRINT) return true
  return Boolean(baselineHash) && inspection.settingsFingerprint === baselineHash
}

export function recordEmptyTargetDatabaseBaseline(
  options: RecordEmptyTargetDatabaseBaselineOptions
): boolean {
  const logger = options.logger ?? console
  const targetDir = resolve(options.targetDir)
  const receipt = readMigrationReceipt(targetDir)
  if (!receipt || receipt.status !== 'failed') return false
  const primaryDbPath = join(targetDir, PRIMARY_DB_NAME)
  if (!isExistingFile(primaryDbPath)) return false
  const inspection = inspectTargetDatabase(primaryDbPath)
  if (!inspection.ok || inspection.hasUserRows || !inspection.settingsFingerprint) return false
  return writeMigrationReceipt(
    targetDir,
    {
      ...receipt,
      updatedAt: timestampFrom(options.now),
      emptyDbAppSettingsHash: inspection.settingsFingerprint
    },
    logger
  )
}

function quarantineTargetDatabases(
  targetDir: string,
  dbPaths: string[],
  timestamp: number,
  logger: Pick<Console, 'info' | 'warn'>
): boolean {
  const backupDir = join(
    targetDir,
    `.ggterm2-user-data-retry-backup-${timestamp}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
  )
  const moved: Array<[string, string]> = []
  try {
    mkdirSync(backupDir, { recursive: true })
    for (const dbPath of dbPaths) {
      for (const suffix of ['', '-wal', '-shm', '-journal', '.key']) {
        const sourcePath = `${dbPath}${suffix}`
        if (!existsSync(sourcePath)) continue
        const backupPath = join(backupDir, basename(sourcePath))
        renameSync(sourcePath, backupPath)
        moved.push([sourcePath, backupPath])
      }
    }
    logger.info(
      `[user-data-migration] Quarantined empty target database before retry: ${backupDir}`
    )
    return true
  } catch (error) {
    for (const [sourcePath, backupPath] of moved.reverse()) {
      try {
        renameSync(backupPath, sourcePath)
      } catch {
        // Keep the preserved copies in the backup directory.
      }
    }
    try {
      if (existsSync(backupDir) && readdirSync(backupDir).length === 0) {
        rmdirSync(backupDir)
      }
    } catch {
      // Preserve the original quarantine error.
    }
    const message = error instanceof Error ? error.message : String(error)
    logger.warn(`[user-data-migration] Failed to quarantine empty target database: ${message}`)
    return false
  }
}

function findSharedSourceDirectories(appDataDir: string, targetDir: string): string[] {
  let entries
  try {
    entries = readdirSync(appDataDir, { withFileTypes: true })
  } catch {
    return []
  }
  const resolvedTarget = resolve(targetDir)
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.toLowerCase() === SHARED_SOURCE_DIR_NAME)
    .map((entry) => resolve(join(appDataDir, entry.name)))
    .filter((candidate) => candidate !== resolvedTarget)
    .sort((left, right) => left.localeCompare(right))
}

function hasCurrentUserData(directoryPath: string): boolean {
  return (
    isExistingFile(join(directoryPath, PRIMARY_DB_NAME)) ||
    isExistingFile(join(directoryPath, LEGACY_DB_NAME))
  )
}

function fileFingerprint(filePath: string): string {
  try {
    const entry = statSync(filePath)
    return `${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}`
  } catch {
    return 'missing'
  }
}

function sourceDatabaseFingerprint(dbPath: string): string {
  return [
    fileFingerprint(dbPath),
    fileFingerprint(`${dbPath}-wal`),
    fileFingerprint(`${dbPath}-journal`)
  ].join('|')
}

function copyStableDatabaseSnapshot(
  sourceDbPath: string,
  rawDirectory: string,
  logger: Pick<Console, 'warn'>
): string {
  const rawDbPath = join(rawDirectory, basename(sourceDbPath))
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    rmSync(rawDirectory, { recursive: true, force: true })
    mkdirSync(rawDirectory, { recursive: true })
    const before = sourceDatabaseFingerprint(sourceDbPath)
    copyFileSync(sourceDbPath, rawDbPath, constants.COPYFILE_EXCL)
    for (const suffix of ['-wal', '-journal']) {
      const sidecarPath = `${sourceDbPath}${suffix}`
      if (isExistingFile(sidecarPath)) {
        copyFileSync(sidecarPath, `${rawDbPath}${suffix}`, constants.COPYFILE_EXCL)
      }
    }
    const after = sourceDatabaseFingerprint(sourceDbPath)
    if (before === after) return rawDbPath
    logger.warn(
      `[user-data-migration] Source database changed during snapshot attempt ${attempt}/3: ${sourceDbPath}`
    )
  }
  throw new Error(`Source database kept changing while copying: ${sourceDbPath}`)
}

function verifySqliteIntegrity(dbPath: string): void {
  const database = new sqlite.DatabaseSync(dbPath, { readOnly: true })
  try {
    const rows = database.prepare('PRAGMA integrity_check').all() as Array<Record<string, unknown>>
    const values = rows.map((row) => Object.values(row)[0])
    if (values.length !== 1 || values[0] !== 'ok') {
      throw new Error(`SQLite integrity check failed for ${dbPath}: ${String(values.join('; '))}`)
    }
  } finally {
    database.close()
  }
}

async function buildConsistentSqliteSnapshot(
  sourceDbPath: string,
  stagingRoot: string,
  destinationName: string,
  backupFunction: SqliteBackupFunction | null,
  logger: Pick<Console, 'warn'>
): Promise<string> {
  const rawDirectory = join(stagingRoot, `raw-${destinationName}`)
  const rawDbPath = copyStableDatabaseSnapshot(sourceDbPath, rawDirectory, logger)
  const destinationPath = join(stagingRoot, 'draft', destinationName)
  const sourceCopy = new sqlite.DatabaseSync(rawDbPath)
  try {
    sourceCopy.exec('PRAGMA busy_timeout = 5000')
    const checkpointRows = sourceCopy
      .prepare('PRAGMA wal_checkpoint(TRUNCATE)')
      .all() as Array<Record<string, unknown>>
    if (checkpointRows.some((row) => Number(row.busy) !== 0)) {
      throw new Error(`SQLite checkpoint was busy for staged snapshot: ${sourceDbPath}`)
    }
    if (backupFunction) {
      await backupFunction(sourceCopy, destinationPath)
    }
  } finally {
    sourceCopy.close()
  }
  if (!backupFunction) {
    copyFileSync(rawDbPath, destinationPath, constants.COPYFILE_EXCL)
  }
  verifySqliteIntegrity(destinationPath)
  return destinationPath
}

function stageAllowedEntry(
  sourcePath: string,
  stagedPath: string,
  logger: Pick<Console, 'warn'>
): StagedEntry | null {
  const entry = lstatSync(sourcePath)
  if (entry.isSymbolicLink()) {
    logger.warn(`[user-data-migration] Skipped symbolic link in user data: ${sourcePath}`)
    return null
  }
  if (entry.isFile()) {
    copyFileSync(sourcePath, stagedPath, constants.COPYFILE_EXCL)
    return { name: basename(stagedPath), kind: 'file' }
  }
  if (entry.isDirectory()) {
    cpSync(sourcePath, stagedPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: false,
      filter: (entryPath) => {
        try {
          return !lstatSync(entryPath).isSymbolicLink()
        } catch {
          return false
        }
      }
    })
    return { name: basename(stagedPath), kind: 'directory' }
  }
  logger.warn(`[user-data-migration] Skipped unsupported user data entry: ${sourcePath}`)
  return null
}

function installNewTargetFile(
  sourcePath: string,
  targetPath: string,
  createdPaths: string[]
): void {
  if (existsSync(targetPath)) {
    throw new Error(`Target path already exists: ${targetPath}`)
  }
  try {
    linkSync(sourcePath, targetPath)
    createdPaths.push(targetPath)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw new Error(`Target path already exists: ${targetPath}`)
    }
    if (!code || !RENAME_FALLBACK_CODES.has(code)) {
      throw error
    }
  }
  if (existsSync(targetPath)) {
    throw new Error(`Target path already exists: ${targetPath}`)
  }
  renameSync(sourcePath, targetPath)
  createdPaths.push(targetPath)
}

function installNewTargetDirectory(
  sourcePath: string,
  targetPath: string,
  createdPaths: string[]
): void {
  if (existsSync(targetPath)) {
    throw new Error(`Target path already exists: ${targetPath}`)
  }
  try {
    renameSync(sourcePath, targetPath)
    createdPaths.push(targetPath)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!code || !RENAME_FALLBACK_CODES.has(code)) {
      throw error
    }
  }
  if (existsSync(targetPath)) {
    throw new Error(`Target path already exists: ${targetPath}`)
  }
  const fallbackPath = join(
    dirname(targetPath),
    `.${basename(targetPath)}.ggterm2-install-${process.pid}-${Math.random().toString(36).slice(2, 10)}.tmp`
  )
  let installed = false
  try {
    cpSync(sourcePath, fallbackPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: false
    })
    if (existsSync(targetPath)) {
      throw new Error(`Target path already exists: ${targetPath}`)
    }
    renameSync(fallbackPath, targetPath)
    installed = true
    createdPaths.push(targetPath)
  } finally {
    if (!installed) {
      try {
        rmSync(fallbackPath, { recursive: true, force: true })
      } catch {
        // Preserve the original directory install error.
      }
    }
  }
}

function rollbackCreatedTargetPaths(targetDir: string, targetExisted: boolean, createdPaths: string[]): void {
  for (const path of [...createdPaths].reverse()) {
    try {
      rmSync(path, { recursive: true, force: true })
    } catch {
      // Preserve the original migration error.
    }
  }
  if (!targetExisted) {
    try {
      if (existsSync(targetDir) && readdirSync(targetDir).length === 0) {
        rmdirSync(targetDir)
      }
    } catch {
      // Preserve the original migration error.
    }
  }
}

export async function migrateCurrentUserData(
  options: MigrateCurrentUserDataOptions
): Promise<UserDataMigrationResult> {
  const logger = options.logger ?? console
  const appDataDir = resolve(options.appDataDir)
  const targetDir = options.targetDir
    ? resolve(options.targetDir)
    : join(appDataDir, TARGET_DIR_NAME)
  const baseResult = {
    sourceDir: null as string | null,
    targetDir,
    copied: [] as string[],
    skipped: [] as string[]
  }
  const timestamp = timestampFrom(options.now)

  const targetPrimaryDb = join(targetDir, PRIMARY_DB_NAME)
  const targetLegacyDb = join(targetDir, LEGACY_DB_NAME)
  const targetDbPaths = [targetPrimaryDb, targetLegacyDb].filter(isExistingFile)
  if (targetDbPaths.length > 0) {
    const receipt = readMigrationReceipt(targetDir)
    if (receipt?.status === 'completed') {
      logger.info(`[user-data-migration] Migration already completed; skipping: ${targetDir}`)
      return { ...baseResult, status: 'skipped', reason: 'already-migrated' }
    }
    if (receipt?.status === 'failed') {
      const safeToRetry = targetDbPaths.every((dbPath) =>
        isRetrySafeTargetDatabase(
          inspectTargetDatabase(dbPath),
          receipt.emptyDbAppSettingsHash
        )
      )
      if (!safeToRetry) {
        logger.warn(
          `[user-data-migration] Target database contains user data or is unreadable; preserving it and disabling automatic retry: ${targetDir}`
        )
        writeMigrationReceipt(
          targetDir,
          {
            version: RECEIPT_VERSION,
            status: 'abandoned',
            sourceDir: receipt.sourceDir,
            targetDir,
            updatedAt: timestamp,
            reason: 'target-has-user-data'
          },
          logger
        )
        return { ...baseResult, status: 'skipped', reason: 'target-has-user-data' }
      }
      if (!quarantineTargetDatabases(targetDir, targetDbPaths, timestamp, logger)) {
        return { ...baseResult, status: 'skipped', reason: 'target-has-database' }
      }
    } else {
      logger.info(`[user-data-migration] Target already contains a database; skipping: ${targetDir}`)
      return { ...baseResult, status: 'skipped', reason: 'target-has-database' }
    }
  }

  let sourceDir: string | null = null
  if (options.sourceDir) {
    const explicitSource = resolve(options.sourceDir)
    if (!isExistingDirectory(explicitSource)) {
      logger.info(`[user-data-migration] Source directory does not exist: ${explicitSource}`)
      return { ...baseResult, status: 'skipped', reason: 'source-missing' }
    }
    sourceDir = explicitSource
  } else {
    const candidates = findSharedSourceDirectories(appDataDir, targetDir)
    const dataCandidates = candidates.filter(hasCurrentUserData)
    if (dataCandidates.length === 0) {
      const reason = candidates.length > 0 ? 'source-has-no-current-data' : 'source-missing'
      logger.info(`[user-data-migration] No current GGTerm2 user data found under: ${appDataDir}`)
      return {
        ...baseResult,
        status: 'skipped',
        reason,
        sourceDir: candidates[0] ?? null
      }
    }
    if (dataCandidates.length > 1) {
      logger.warn(
        `[user-data-migration] Multiple candidate source directories found; skipping automatic migration: ${dataCandidates.join(', ')}`
      )
      return {
        ...baseResult,
        status: 'skipped',
        reason: 'ambiguous-source',
        sourceDir: dataCandidates[0] ?? null
      }
    }
    sourceDir = dataCandidates[0] ?? null
  }

  if (!sourceDir || !hasCurrentUserData(sourceDir)) {
    logger.info(`[user-data-migration] Source has no current GGTerm2 database: ${String(sourceDir)}`)
    return {
      ...baseResult,
      status: 'skipped',
      reason: 'source-has-no-current-data',
      sourceDir
    }
  }

  const stagingParent = dirname(targetDir)
  const stagingRoot = join(
    stagingParent,
    `.ggterm2-user-data-migration-${timestamp}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
  )
  const targetExisted = existsSync(targetDir)
  const createdTargetPaths: string[] = []
  const copied: string[] = []
  const skipped: string[] = []

  try {
    mkdirSync(join(stagingRoot, 'draft'), { recursive: true })
    const sourcePrimaryDb = join(sourceDir, PRIMARY_DB_NAME)
    const sourceLegacyDb = join(sourceDir, LEGACY_DB_NAME)
    const defaultBackup =
      typeof sqlite.backup === 'function' ? sqlite.backup.bind(sqlite) : null
    const backupFunction =
      options.backup === undefined ? defaultBackup : options.backup

    const stagedEntries: StagedEntry[] = []
    for (const entryName of MIGRATABLE_USER_DATA_ENTRIES) {
      const sourceEntry = join(sourceDir, entryName)
      const targetEntry = join(targetDir, entryName)
      if (!existsSync(sourceEntry)) continue
      if (existsSync(targetEntry)) {
        skipped.push(entryName)
        continue
      }
      const stagedEntry = stageAllowedEntry(
        sourceEntry,
        join(stagingRoot, 'draft', entryName),
        logger
      )
      if (stagedEntry) stagedEntries.push(stagedEntry)
    }

    let stagedLegacyDb: string | null = null
    if (isExistingFile(sourceLegacyDb)) {
      stagedLegacyDb = await buildConsistentSqliteSnapshot(
        sourceLegacyDb,
        stagingRoot,
        LEGACY_DB_NAME,
        backupFunction,
        logger
      )
    }
    let stagedLegacyKey: string | null = null
    const sourceLegacyKey = `${sourceLegacyDb}.key`
    if (stagedLegacyDb && isExistingFile(sourceLegacyKey)) {
      const stagedKey = stageAllowedEntry(
        sourceLegacyKey,
        join(stagingRoot, 'draft', LEGACY_DB_KEY_NAME),
        logger
      )
      if (stagedKey) stagedLegacyKey = join(stagingRoot, 'draft', stagedKey.name)
    }

    let stagedPrimaryDb: string | null = null
    if (isExistingFile(sourcePrimaryDb)) {
      stagedPrimaryDb = await buildConsistentSqliteSnapshot(
        sourcePrimaryDb,
        stagingRoot,
        PRIMARY_DB_NAME,
        backupFunction,
        logger
      )
    }
    let stagedPrimaryKey: string | null = null
    const sourcePrimaryKey = `${sourcePrimaryDb}.key`
    if (stagedPrimaryDb && isExistingFile(sourcePrimaryKey)) {
      const stagedKey = stageAllowedEntry(
        sourcePrimaryKey,
        join(stagingRoot, 'draft', PRIMARY_DB_KEY_NAME),
        logger
      )
      if (stagedKey) stagedPrimaryKey = join(stagingRoot, 'draft', stagedKey.name)
    }

    if (!stagedLegacyDb && !stagedPrimaryDb) {
      return {
        ...baseResult,
        status: 'skipped',
        reason: 'source-has-no-current-data',
        sourceDir
      }
    }

    if (isExistingFile(targetPrimaryDb) || isExistingFile(targetLegacyDb)) {
      logger.info(
        `[user-data-migration] Target database appeared during staging; skipping: ${targetDir}`
      )
      return {
        ...baseResult,
        status: 'skipped',
        reason: 'target-has-database',
        sourceDir
      }
    }

    mkdirSync(targetDir, { recursive: true })
    for (const stagedEntry of stagedEntries) {
      const stagedPath = join(stagingRoot, 'draft', stagedEntry.name)
      const targetPath = join(targetDir, stagedEntry.name)
      if (stagedEntry.kind === 'directory') {
        installNewTargetDirectory(stagedPath, targetPath, createdTargetPaths)
      } else {
        installNewTargetFile(stagedPath, targetPath, createdTargetPaths)
      }
      copied.push(stagedEntry.name)
    }
    if (stagedPrimaryDb) {
      const targetPrimaryKey = join(targetDir, PRIMARY_DB_KEY_NAME)
      if (stagedPrimaryKey && existsSync(targetPrimaryKey)) {
        rmSync(targetPrimaryKey, { force: true })
      }
      installNewTargetFile(stagedPrimaryDb, targetPrimaryDb, createdTargetPaths)
      copied.push(PRIMARY_DB_NAME)
      if (stagedPrimaryKey) {
        installNewTargetFile(stagedPrimaryKey, targetPrimaryKey, createdTargetPaths)
        copied.push(PRIMARY_DB_KEY_NAME)
      }
    }
    if (stagedLegacyDb) {
      const targetLegacyKey = join(targetDir, LEGACY_DB_KEY_NAME)
      if (stagedLegacyKey && existsSync(targetLegacyKey)) {
        rmSync(targetLegacyKey, { force: true })
      }
      installNewTargetFile(stagedLegacyDb, targetLegacyDb, createdTargetPaths)
      copied.push(LEGACY_DB_NAME)
      if (stagedLegacyKey) {
        installNewTargetFile(stagedLegacyKey, targetLegacyKey, createdTargetPaths)
        copied.push(LEGACY_DB_KEY_NAME)
      }
    }

    writeMigrationReceipt(
      targetDir,
      {
        version: RECEIPT_VERSION,
        status: 'completed',
        sourceDir,
        targetDir,
        updatedAt: timestamp,
        reason: 'migrated',
        copied,
        skipped
      },
      logger
    )
    logger.info(
      `[user-data-migration] Migrated current GGTerm2 user data from ${sourceDir} to ${targetDir}: ${copied.join(', ')}`
    )
    return {
      status: 'migrated',
      reason: 'migrated',
      sourceDir,
      targetDir,
      copied,
      skipped
    }
  } catch (error) {
    rollbackCreatedTargetPaths(targetDir, targetExisted, createdTargetPaths)
    const message = error instanceof Error ? error.message : String(error)
    writeMigrationReceipt(
      targetDir,
      {
        version: RECEIPT_VERSION,
        status: 'failed',
        sourceDir,
        targetDir,
        updatedAt: timestamp,
        reason: 'migration-failed',
        error: message
      },
      logger
    )
    logger.error(
      `[user-data-migration] Failed to migrate current GGTerm2 user data; source preserved at ${sourceDir}: ${message}`
    )
    return {
      ...baseResult,
      status: 'failed',
      reason: 'migration-failed',
      sourceDir,
      error: message
    }
  } finally {
    try {
      rmSync(stagingRoot, { recursive: true, force: true })
    } catch {
      // Staging cleanup must not block application startup.
    }
  }
}
