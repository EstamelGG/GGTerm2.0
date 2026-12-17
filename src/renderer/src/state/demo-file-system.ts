import type {
  ListLocalDirectoryResult,
  LocalFileEntry,
  OpenLocalPathResult,
  ReadLocalFileResult,
  WriteLocalFileResult
} from '@shared/ipc'
import { hasExplicitPathRoot } from '@shared/local-path'

const DEMO_FILES = new Map<string, string>([
  [
    '~/deploy/api-gateway/nginx.conf',
    `worker_processes auto;

events {
    worker_connections 4096;
}

http {
    limit_req_zone $binary_remote_addr zone=api_burst:10m rate=20r/s;

    upstream api_gateway {
        server 127.0.0.1:8080 max_fails=3 fail_timeout=15s;
        keepalive 64;
    }

    server {
        listen 80;
        server_name api-gateway.internal;

        location / {
            limit_req zone=api_burst burst=40 nodelay;
            proxy_pass http://api_gateway;
            proxy_http_version 1.1;
            proxy_set_header Connection "";
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
        }
    }
}
`
  ],
  [
    '~/deploy/api-gateway/deploy.sh',
    `#!/usr/bin/env bash
set -euo pipefail

ssh prod-api-02 "nginx -t"
rsync -av ./nginx.conf prod-api-02:/etc/nginx/nginx.conf
ssh prod-api-02 "systemctl reload nginx"
`
  ],
  [
    '~/deploy/api-gateway/docker-compose.yml',
    `services:
  api-gateway:
    image: ggterm/api-gateway:stable
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
`
  ],
  [
    '~/deploy/api-gateway/conf.d/upstream.conf',
    `upstream api_gateway {
    server 127.0.0.1:8080 max_fails=3 fail_timeout=15s;
    keepalive 64;
}
`
  ],
  [
    '~/deploy/api-gateway/conf.d/rate-limit.conf',
    `limit_req_zone $binary_remote_addr zone=api_burst:10m rate=20r/s;
limit_req zone=api_burst burst=40 nodelay;
`
  ],
  [
    '~/infra/k8s-manifests/deployment.yaml',
    `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-gateway
spec:
  replicas: 3
  selector:
    matchLabels:
      app: api-gateway
`
  ],
  [
    '~/infra/k8s-manifests/service.yaml',
    `apiVersion: v1
kind: Service
metadata:
  name: api-gateway
spec:
  selector:
    app: api-gateway
  ports:
    - port: 80
      targetPort: 8080
`
  ],
  [
    '~/infra/k8s-manifests/configmap.yaml',
    `apiVersion: v1
kind: ConfigMap
metadata:
  name: api-gateway-config
data:
  RATE_LIMIT_BURST: "40"
  UPSTREAM_TIMEOUT: "15s"
`
  ],
  [
    '~/ops/pg-scripts/backup.sh',
    `#!/usr/bin/env bash
set -euo pipefail
pg_dump --format=custom --file=/var/backups/pg/current.dump "$DATABASE_URL"
`
  ],
  [
    '~/ops/pg-scripts/verify-replication.sql',
    `SELECT client_addr,
       state,
       replay_lag
FROM pg_stat_replication
ORDER BY replay_lag DESC;
`
  ],
  [
    '~/ops/pg-scripts/README.md',
    `# PostgreSQL 运维脚本

- \`backup.sh\`：生成压缩数据库备份。
- \`verify-replication.sql\`：检查主从复制延迟。
`
  ],
  [
    '~/.ssh/prod-keys/README.txt',
    '浏览器预览模式不会读取本机私钥。请在桌面端打开该目录。'
  ],
  [
    'D:/tmp/nginx.conf',
    `worker_processes auto;

events {
    worker_connections 2048;
}

http {
    server {
        listen 80 default_server;
        server_name _;
        return 200 "GGTerm demo gateway";
    }
}
`
  ],
  [
    'D:/tmp/deploy.sh',
    `#!/usr/bin/env bash
set -euo pipefail

echo "Deploying from D:/tmp"
`
  ],
  [
    'D:/tmp/docker-compose.yml',
    `services:
  gateway:
    image: nginx:stable-alpine
    ports:
      - "8080:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
`
  ],
  [
    '/etc/nginx/nginx.conf',
    `worker_processes auto;

events {
    worker_connections 1024;
}

http {
    include /etc/nginx/conf.d/*.conf;
}
`
  ]
])

const DEMO_DIRS = buildDirectorySet()

function toVirtualPath(input: string): string {
  let value = input.trim().replace(/\\/g, '/')
  if (!value) return ''
  if (/^[a-z]:\/+$/.test(value)) {
    return `${value[0]!.toUpperCase()}:/`
  }
  if (value.length > 1) value = value.replace(/\/+$/, '')
  if (/^[a-z]:/.test(value)) {
    value = `${value[0]!.toUpperCase()}${value.slice(1)}`
  }
  return value
}

function normalizeVirtualSegments(value: string): string {
  let prefix = ''
  let rest = value

  if (rest === '~') return '~'
  if (rest.startsWith('~/')) {
    prefix = '~'
    rest = rest.slice(2)
  } else if (/^[A-Z]:\//.test(rest)) {
    prefix = rest.slice(0, 2)
    rest = rest.slice(3)
  } else if (rest.startsWith('/')) {
    prefix = '/'
    rest = rest.slice(1)
  }

  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part)
  }

  if (prefix === '~') return parts.length > 0 ? `~/${parts.join('/')}` : '~'
  if (prefix === '/') return `/${parts.join('/')}`
  if (/^[A-Z]:$/.test(prefix)) return parts.length > 0 ? `${prefix}/${parts.join('/')}` : `${prefix}/`
  return parts.join('/')
}

function resolveVirtualPath(input: string, baseDir?: string): string {
  const normalized = toVirtualPath(input)
  if (hasExplicitPathRoot(normalized)) return normalizeVirtualSegments(normalized)
  const base = baseDir ? toVirtualPath(baseDir) : ''
  if (base) return normalizeVirtualSegments(`${base}/${normalized}`)
  return normalizeVirtualSegments(normalized)
}

function virtualParent(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  if (index < 0) return ''
  if (index === 0) return '/'
  const parent = filePath.slice(0, index)
  return /^[A-Z]:$/.test(parent) ? `${parent}/` : parent
}

function virtualName(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  return index >= 0 ? filePath.slice(index + 1) : filePath
}

function buildDirectorySet(): Set<string> {
  const dirs = new Set<string>(['~', '/'])
  for (const filePath of DEMO_FILES.keys()) {
    let cursor = virtualParent(filePath)
    while (cursor) {
      dirs.add(cursor)
      if (cursor === '/' || cursor === '~' || /^[A-Z]:\/$/.test(cursor)) break
      const next = virtualParent(cursor)
      if (!next || next === cursor) break
      cursor = next
    }
  }
  return dirs
}

function displayVirtualPath(virtualPath: string, preferBackslash: boolean): string {
  const normalized = virtualPath === '~' ? '~' : virtualPath
  if (normalized === '~') return '~'
  if (normalized === '/') return '/'
  if (preferBackslash && /^[A-Z]:\//.test(normalized)) {
    return normalized.replace(/\//g, '\\')
  }
  return normalized
}

function kindOfVirtualPath(virtualPath: string): 'file' | 'directory' | 'missing' {
  if (DEMO_FILES.has(virtualPath)) return 'file'
  if (DEMO_DIRS.has(virtualPath)) return 'directory'
  const withSlash = virtualPath.endsWith('/') ? virtualPath : `${virtualPath}/`
  for (const dir of DEMO_DIRS) {
    if (dir.startsWith(withSlash)) return 'directory'
  }
  return 'missing'
}

function joinVirtualPath(directoryKey: string, name: string): string {
  if (directoryKey === '/') return `/${name}`
  if (directoryKey === '~') return `~/${name}`
  if (/^[A-Z]:\/$/.test(directoryKey)) return `${directoryKey}${name}`
  return `${directoryKey}/${name}`
}

const PREVIEW_ACCESS_ERROR = '浏览器预览模式无法访问该本机路径，请在桌面端打开'
const PREVIEW_EXTERNAL_ERROR = '浏览器预览模式无法调用系统外部应用，请在桌面端使用此功能'

export function listDemoDirectory(
  rawPath: string,
  baseDir?: string
): ListLocalDirectoryResult {
  const preferBackslash = /^[A-Za-z]:\\/.test(rawPath.trim())
  const virtualPath = resolveVirtualPath(rawPath, baseDir)
  const kind = kindOfVirtualPath(virtualPath)
  if (kind === 'missing') {
    return { ok: false, path: displayVirtualPath(virtualPath, preferBackslash), error: PREVIEW_ACCESS_ERROR }
  }
  if (kind === 'file') {
    return {
      ok: false,
      path: displayVirtualPath(virtualPath, preferBackslash),
      error: '目标不是目录'
    }
  }

  const childMap = new Map<string, { isDirectory: boolean; size?: number }>()
  const directoryKey =
    virtualPath === '/' || /^[A-Z]:\/$/.test(virtualPath)
      ? virtualPath
      : virtualPath.replace(/\/$/, '')

  for (const filePath of DEMO_FILES.keys()) {
    const parent = virtualParent(filePath)
    if (parent === directoryKey) {
      childMap.set(virtualName(filePath), {
        isDirectory: false,
        size: new TextEncoder().encode(DEMO_FILES.get(filePath) ?? '').length
      })
    }
  }
  for (const dirPath of DEMO_DIRS) {
    if (dirPath === directoryKey) continue
    const parent = virtualParent(dirPath)
    if (parent === directoryKey) {
      childMap.set(virtualName(dirPath), { isDirectory: true })
    }
  }

  const entries: LocalFileEntry[] = Array.from(childMap.entries())
    .map(([name, meta]) => {
      const childVirtual = joinVirtualPath(directoryKey, name)
      return {
        name,
        path: displayVirtualPath(childVirtual, preferBackslash),
        isDirectory: meta.isDirectory,
        ...(meta.isDirectory ? {} : { size: meta.size }),
        modifiedAt: Date.now()
      }
    })
    .sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', {
        numeric: true,
        sensitivity: 'base'
      })
    })

  return {
    ok: true,
    path: displayVirtualPath(virtualPath, preferBackslash),
    entries,
    total: entries.length,
    truncated: false
  }
}

export function readDemoLocalFile(rawPath: string, baseDir?: string): ReadLocalFileResult {
  const preferBackslash = /^[A-Za-z]:\\/.test(rawPath.trim())
  const virtualPath = resolveVirtualPath(rawPath, baseDir)
  const kind = kindOfVirtualPath(virtualPath)
  if (kind === 'directory') {
    return {
      ok: true,
      path: displayVirtualPath(virtualPath, preferBackslash),
      kind: 'directory',
      modifiedAt: Date.now()
    }
  }
  if (kind === 'missing') {
    return {
      ok: false,
      path: displayVirtualPath(virtualPath, preferBackslash),
      error: PREVIEW_ACCESS_ERROR
    }
  }
  const content = DEMO_FILES.get(virtualPath) ?? ''
  return {
    ok: true,
    path: displayVirtualPath(virtualPath, preferBackslash),
    kind: 'text',
    content,
    size: new TextEncoder().encode(content).length,
    modifiedAt: Date.now()
  }
}

export function writeDemoLocalFile(
  rawPath: string,
  content: string,
  baseDir?: string
): WriteLocalFileResult {
  const preferBackslash = /^[A-Za-z]:\\/.test(rawPath.trim())
  const virtualPath = resolveVirtualPath(rawPath, baseDir)
  if (!DEMO_FILES.has(virtualPath)) {
    return {
      ok: false,
      path: displayVirtualPath(virtualPath, preferBackslash),
      error: '浏览器预览模式仅支持保存示例文件，请在桌面端编辑真实文件'
    }
  }
  DEMO_FILES.set(virtualPath, content)
  return {
    ok: true,
    path: displayVirtualPath(virtualPath, preferBackslash),
    size: new TextEncoder().encode(content).length,
    modifiedAt: Date.now()
  }
}

export function openDemoLocalPathExternal(): OpenLocalPathResult {
  return { ok: false, error: PREVIEW_EXTERNAL_ERROR }
}

export function revealDemoLocalPath(): OpenLocalPathResult {
  return { ok: false, error: PREVIEW_EXTERNAL_ERROR }
}
