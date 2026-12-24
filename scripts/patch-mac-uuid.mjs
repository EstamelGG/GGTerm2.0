import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const LC_UUID = 0x1b
const MH_MAGICS = new Map([
  ['cffaedfe', { endian: 'le', is64: true }],
  ['feedfacf', { endian: 'be', is64: true }],
  ['cefaedfe', { endian: 'le', is64: false }],
  ['feedface', { endian: 'be', is64: false }]
])
const FAT_MAGICS = new Map([
  [0xcafebabe, { endian: 'be', is64: false }],
  [0xbebafeca, { endian: 'le', is64: false }],
  [0xcafebabf, { endian: 'be', is64: true }],
  [0xbfbafeca, { endian: 'le', is64: true }]
])

function formatUuid(bytes) {
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join('-').toUpperCase()
}

export function deriveMachOUuid(seed, archKey = '') {
  const digest = createHash('sha256')
    .update('GGTerm2.macOS.LC_UUID.v1\0')
    .update(seed)
    .update('\0')
    .update(archKey)
    .digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes
}

function readUInt32(buffer, offset, endian) {
  return endian === 'be' ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset)
}

function readUInt64(buffer, offset, endian) {
  const value =
    endian === 'be' ? buffer.readBigUInt64BE(offset) : buffer.readBigUInt64LE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Mach-O 偏移超出安全整数范围')
  }
  return Number(value)
}

function writeBuffer(buffer, offset, value) {
  if (offset < 0 || offset + value.length > buffer.length) {
    throw new Error(`Mach-O LC_UUID 写入越界：${offset}`)
  }
  value.copy(buffer, offset)
}

function patchThinMachO(buffer, sliceOffset, sliceSize, seed, archKey) {
  const magic = buffer.subarray(sliceOffset, sliceOffset + 4).toString('hex')
  const format = MH_MAGICS.get(magic)
  if (!format) {
    throw new Error(`不支持的 Mach-O 格式：${magic}`)
  }
  const endian = format.endian
  const headerSize = format.is64 ? 32 : 28
  const ncmds = readUInt32(buffer, sliceOffset + 16, endian)
  let commandOffset = sliceOffset + headerSize
  const commandLimit = sliceOffset + (sliceSize ?? buffer.length - sliceOffset)
  const uuidBytes = deriveMachOUuid(seed, `${archKey}:${magic}`)
  let patched = 0

  for (let index = 0; index < ncmds; index += 1) {
    if (commandOffset + 8 > commandLimit) {
      throw new Error('Mach-O load commands 超出文件范围')
    }
    const command = readUInt32(buffer, commandOffset, endian)
    const commandSize = readUInt32(buffer, commandOffset + 4, endian)
    if (commandSize < 8 || commandOffset + commandSize > commandLimit) {
      throw new Error('Mach-O load command 尺寸无效')
    }
    if (command === LC_UUID) {
      if (commandSize < 24) {
        throw new Error('Mach-O LC_UUID 尺寸无效')
      }
      writeBuffer(buffer, commandOffset + 8, uuidBytes)
      patched += 1
    }
    commandOffset += commandSize
  }

  if (patched === 0) {
    throw new Error('未找到 Mach-O LC_UUID')
  }
  return uuidBytes
}

export function patchMachOBuffer(buffer, seed) {
  if (buffer.length < 4) {
    throw new Error('可执行文件过短')
  }
  const magicBe = buffer.readUInt32BE(0)
  const fat = FAT_MAGICS.get(magicBe)
  if (fat) {
    const count = readUInt32(buffer, 4, fat.endian)
    const entrySize = fat.is64 ? 32 : 20
    const uuids = []
    for (let index = 0; index < count; index += 1) {
      const entryOffset = 8 + index * entrySize
      if (entryOffset + entrySize > buffer.length) {
        throw new Error('Fat Mach-O 头越界')
      }
      const cpuType = readUInt32(buffer, entryOffset, fat.endian)
      const cpuSubtype = readUInt32(buffer, entryOffset + 4, fat.endian)
      const sliceOffset = fat.is64
        ? readUInt64(buffer, entryOffset + 8, fat.endian)
        : readUInt32(buffer, entryOffset + 8, fat.endian)
      const sliceSize = fat.is64
        ? readUInt64(buffer, entryOffset + 16, fat.endian)
        : readUInt32(buffer, entryOffset + 12, fat.endian)
      uuids.push(
        patchThinMachO(
          buffer,
          sliceOffset,
          sliceSize,
          seed,
          `${cpuType}:${cpuSubtype}:${index}`
        )
      )
    }
    return uuids
  }
  return [patchThinMachO(buffer, 0, buffer.length, seed, 'thin')]
}

function readBundleId(appBundle) {
  const plistPath = join(appBundle, 'Contents', 'Info.plist')
  return execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plistPath],
    { encoding: 'utf8' }
  ).trim()
}

function readExecutableName(appBundle) {
  const plistPath = join(appBundle, 'Contents', 'Info.plist')
  try {
    return execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plistPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim()
  } catch {
    const expectedName = basename(appBundle, '.app')
    const executable = join(appBundle, 'Contents', 'MacOS', expectedName)
    if (existsSync(executable)) return expectedName
    throw new Error(`无法确定应用可执行文件：${appBundle}`)
  }
}

function listExecutables(appBundle) {
  const executables = [join(appBundle, 'Contents', 'MacOS', readExecutableName(appBundle))]
  const helperRoots = [
    join(appBundle, 'Contents', 'Frameworks'),
    join(appBundle, 'Contents', 'Library', 'LoginItems')
  ]
  for (const root of helperRoots) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('.app')) continue
      const helper = join(root, entry.name)
      const helperExecutable = join(helper, 'Contents', 'MacOS', readExecutableName(helper))
      if (existsSync(helperExecutable)) executables.push(helperExecutable)
    }
  }
  return executables
}

export function patchMacAppUuids(appBundle, options = {}) {
  const resolvedBundle = resolve(appBundle)
  const bundleId = options.bundleId ?? readBundleId(resolvedBundle)
  const results = []
  for (const executable of listExecutables(resolvedBundle)) {
    const stat = statSync(executable)
    if (!stat.isFile() || stat.size < 4) continue
    const original = readFileSync(executable)
    const buffer = Buffer.from(original)
    const seed = `${bundleId}:${relative(resolvedBundle, executable).split('\\').join('/')}`
    const uuids = patchMachOBuffer(buffer, seed)
    const changed = !original.equals(buffer)
    if (changed) writeFileSync(executable, buffer)
    results.push({
      executable,
      uuids: uuids.map(formatUuid),
      changed
    })
  }
  if (results.length === 0) {
    throw new Error(`未找到可执行文件：${resolvedBundle}`)
  }
  return results
}

function main() {
  const appBundle = process.argv[2]
  if (!appBundle) {
    console.error('用法：node scripts/patch-mac-uuid.mjs <App.app>')
    process.exit(1)
  }
  for (const result of patchMacAppUuids(appBundle)) {
    const state = result.changed ? 'updated' : 'unchanged'
    console.log(
      `[mac-uuid] ${basename(result.executable)} (${state}) -> ${result.uuids.join(', ')}`
    )
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
