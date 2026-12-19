import { parseCommandLinkUrl, type SlashCommandDef } from './composer-directives'

export type ResourceLink =
  | { kind: 'command'; command: SlashCommandDef; url: string }
  | { kind: 'host'; hostId: string; url: string }
  | { kind: 'local-file'; path: string; url: string }
  | { kind: 'local-directory'; path: string; url: string }
  | { kind: 'remote-file'; hostId: string; path: string; url: string }

export const RESOURCE_LINK_PROMPT_GUIDANCE = `Internal resource links: when referencing resources that the user should be able to open, emit standard Markdown links using the internal ggterm:// scheme:
- Local file: [filename](ggterm://file/local?path=<percent-encoded absolute path>)
- Local directory: [dirname](ggterm://dir/local?path=<percent-encoded absolute path>)
- Remote file: [filename](ggterm://file/remote?hostId=<hostId>&path=<percent-encoded absolute path>)
- Remote host: [host alias](ggterm://host/<hostId>)
- Built-in slash command: [title](ggterm://command/<canonical-command-name>)
Use a clear label such as the filename, directory name, or host alias.
Percent-encode path values (encodeURIComponent-style) so spaces, #, &, parentheses, and non-ASCII characters stay inside the link. Never emit ggterm:// links inside shell commands or fenced code blocks. Do not create links for remote directories; write those as plain text or inline code. Bare paths in plain text and inline code are displayed verbatim and are not clickable, so use structured links when an open action is useful. Only link resources that exist and are available in the current context; obtain hostId values from list_hosts or the runtime context.`

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseQueryParams(query: string): Map<string, string> {
  const params = new Map<string, string>()
  for (const part of query.split('&')) {
    if (!part) continue
    const separator = part.indexOf('=')
    const rawKey = separator >= 0 ? part.slice(0, separator) : part
    const rawValue = separator >= 0 ? part.slice(separator + 1) : ''
    const key = safeDecode(rawKey).trim().toLowerCase()
    if (!key) continue
    params.set(key, safeDecode(rawValue))
  }
  return params
}

export function parseResourceLinkUrl(rawUrl: string): ResourceLink | null {
  const url = rawUrl.trim()
  if (!/^ggterm:\/\//i.test(url)) return null

  const command = parseCommandLinkUrl(url)
  if (command) {
    return { kind: 'command', command, url }
  }

  const hostMatch = url.match(/^ggterm:\/\/host\/([^/?#]+)\/?$/i)
  if (hostMatch) {
    const hostId = safeDecode(hostMatch[1] ?? '').trim()
    return hostId ? { kind: 'host', hostId, url } : null
  }

  const localFileMatch = url.match(/^ggterm:\/\/file\/local(?:\?([^#]*))?$/i)
  if (localFileMatch) {
    const path = (parseQueryParams(localFileMatch[1] ?? '').get('path') ?? '').trim()
    return path ? { kind: 'local-file', path, url } : null
  }

  const remoteFileMatch = url.match(/^ggterm:\/\/file\/remote\?([^#]*)$/i)
  if (remoteFileMatch) {
    const params = parseQueryParams(remoteFileMatch[1] ?? '')
    const hostId = (params.get('hostid') ?? '').trim()
    const path = (params.get('path') ?? '').trim()
    return hostId && path ? { kind: 'remote-file', hostId, path, url } : null
  }

  const localDirectoryMatch = url.match(/^ggterm:\/\/dir\/local(?:\?([^#]*))?$/i)
  if (localDirectoryMatch) {
    const path = (parseQueryParams(localDirectoryMatch[1] ?? '').get('path') ?? '').trim()
    return path ? { kind: 'local-directory', path, url } : null
  }

  return null
}
