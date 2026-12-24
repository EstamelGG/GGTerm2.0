import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { stringify } from 'yaml'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const zipPath = resolve(
  process.argv[2] ??
    join(root, 'dist', `${packageJson.productName}-${packageJson.version}-arm64-mac.zip`)
)
const zipName = basename(zipPath)
const hash = createHash('sha512')
await pipeline(createReadStream(zipPath), hash)
const sha512 = hash.digest('base64')
const size = statSync(zipPath).size
const metadataPath = join(dirname(zipPath), 'latest-mac.yml')
const metadata = {
  version: packageJson.version,
  files: [{ url: zipName, sha512, size }],
  path: zipName,
  sha512
}
writeFileSync(
  metadataPath,
  `${stringify(metadata, { lineWidth: 0 })}releaseDate: '${new Date().toISOString()}'\n`,
  'utf8'
)
console.log(`[mac-update] wrote ${metadataPath} for ${zipName} (${size} bytes)`)
