import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { open, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelMessage } from 'ai'
import { getResourceSessionsRoot } from './resource-library'

const RESULT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:json|(?:partial\.)?txt)$/
export const MAX_RESULT_BYTES = 32_000_000
const MAX_THREAD_BYTES = 128_000_000
const MAX_THREAD_FILES = 1000
const reservations = new Map<string, { bytes: number; count: number }>()

function resultDirectory(threadId: string, create: boolean): string {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,119}$/.test(threadId)) throw new Error('Invalid thread ID')
  let dir = realpathSync(getResourceSessionsRoot())
  for (const segment of [threadId, 'artifacts', 'mcp-results']) {
    dir = join(dir, segment)
    if (create && !existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new Error('Invalid result directory')
  }
  return dir
}

function inspect(dir: string) {
  let bytes = 0
  const files = []
  for (const name of readdirSync(dir)) {
    if (!RESULT_NAME.test(name)) continue
    const stat = lstatSync(join(dir, name))
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid result file')
    bytes += stat.size
    files.push(name)
  }
  return { bytes, files }
}

export async function saveToolResult(threadId: string, text: string, format: 'json' | 'text', partial: boolean) {
  const dir = resultDirectory(threadId, true)
  const { bytes, files } = inspect(dir)
  const pending = reservations.get(dir) ?? { bytes: 0, count: 0 }
  const outputBytes = Buffer.byteLength(text)
  if (files.length + pending.count >= MAX_THREAD_FILES ||
      bytes + pending.bytes + outputBytes > MAX_THREAD_BYTES || outputBytes > MAX_RESULT_BYTES) {
    throw new Error('Tool result storage limit reached for this conversation')
  }
  const resultId = randomUUID() + (partial ? '.partial.txt' : format === 'json' ? '.json' : '.txt')
  const outputFile = join(dir, resultId)
  // Reserve before yielding. A concurrent fork only sees fully published results.
  pending.count++
  pending.bytes += outputBytes
  reservations.set(dir, pending)
  const staging = outputFile + '.part'
  try {
    await writeFile(staging, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameSync(staging, outputFile)
    return { resultId, outputFile, outputChars: text.length, outputBytes }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(staging, { force: true })
    throw error
  } finally {
    pending.count--
    pending.bytes -= outputBytes
    if (!pending.count) reservations.delete(dir)
  }
}

export async function withToolResult<T>(
  threadId: string, resultId: string, read: (file: FileHandle, size: number) => Promise<T>
) {
  if (!RESULT_NAME.test(resultId) || resultId.endsWith('.partial.txt')) {
    throw new Error('A complete result ID is required')
  }
  const path = join(resultDirectory(threadId, false), resultId)
  const entry = lstatSync(path)
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('Invalid result file')
  const file = await open(path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_RESULT_BYTES ||
        stat.dev !== entry.dev || stat.ino !== entry.ino) throw new Error('Invalid result file')
    return await read(file, stat.size)
  } finally {
    await file.close()
  }
}

export function readToolResult(threadId: string, resultId: string) {
  return withToolResult(threadId, resultId, file => file.readFile('utf8'))
}

export function readToolResultExcerpt(threadId: string, resultId: string, start: number, signal?: AbortSignal) {
  return withToolResult(threadId, resultId, async (file, size) => {
    // Count UTF-16 offsets over decoded chunks to preserve totalChars without
    // loading or parsing the full result. JSON escaping can expand each unit 6x.
    let totalChars = 0
    let text = ''
    if (size) {
      const stream = file.createReadStream({ encoding: 'utf8', autoClose: false, end: size - 1, signal })
      for await (const chunk of stream) {
        const from = Math.max(0, start - totalChars)
        if (from < chunk.length && text.length < 500) {
          text += chunk.slice(from, from + 500 - text.length)
        }
        totalChars += chunk.length
      }
    }
    if (start > totalChars) throw new Error('Offset exceeds the result length')
    if (/^[\uDC00-\uDFFF]/.test(text)) throw new Error('Offset splits a Unicode character. Use nextRawOffset.')
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1)
    const end = start + text.length
    return { text, totalChars, ...(end < totalChars ? { nextRawOffset: end } : {}) }
  })
}

// The caller owns a fresh decoded transcript. Only modified rows need to be re-encoded.
export function rebaseForkedResults(messages: ModelMessage[], paths?: ReadonlyMap<string, string>): boolean {
  let changed = false
  for (const message of messages) {
    if (message.role !== 'tool') continue
    for (const part of message.content) {
      if (part.type !== 'tool-result' || part.output.type !== 'json') continue
      const value = part.output.value
      if (!value || typeof value !== 'object' || !('outputFile' in value) || typeof value.outputFile !== 'string') continue
      // Built-ins and MCP share the same managed envelope. Older MCP records
      // predate resultId, while other tools may reference ordinary user files.
      const managed = 'delivery' in value && value.delivery === 'file' && 'resultId' in value &&
        typeof value.resultId === 'string' && RESULT_NAME.test(value.resultId)
      if (!managed && !part.toolName.startsWith('mcp_')) continue
      const { outputFile, ...metadata } = value
      const replacement = paths?.get(outputFile)
      part.output = {
        type: 'json',
        value: replacement ? { ...metadata, outputFile: replacement } : {
          ...metadata, unavailable: true, note: 'Source result unavailable in this fork. Do not automatically rerun the tool.'
        }
      }
      changed = true
    }
  }
  return changed
}

// Fork only managed artifacts. Keep IDs stable and give the new conversation its own files.
export function forkToolResults(sourceId: string, targetId: string) {
  const source = resultDirectory(sourceId, false)
  if (!existsSync(source)) return
  const { files, bytes } = inspect(source)
  if (files.length === 0) return
  if (bytes > MAX_THREAD_BYTES || files.length > MAX_THREAD_FILES) throw new Error('Tool result storage limit reached')
  if (existsSync(resultDirectory(targetId, false))) throw new Error('Result directory already exists')
  const target = resultDirectory(targetId, true)
  const rollback = () => rmSync(target, { recursive: true, force: true })
  try {
    const paths = new Map<string, string>()
    for (const id of files) {
      const from = join(source, id)
      const to = join(target, id)
      copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      paths.set(from, to)
    }
    return { paths, rollback }
  } catch (error) {
    rollback()
    throw error
  }
}
