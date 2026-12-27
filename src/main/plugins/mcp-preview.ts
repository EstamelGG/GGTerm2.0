import type { McpServerConfig } from '@shared/types'
import { sensitiveKey, sensitiveText } from '../agent/sensitive-data'

const hidden = '[redacted]'

// Paths can be opaque credentials (e.g. webhook URLs). Only retain public
// transport routes. Never copy the original query, userinfo or fragment.
export function mcpEndpoint(raw?: string): string {
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    const route = /^\/(?:mcp|sse)?\/?$/.test(url.pathname) ? url.pathname : '/…'
    return url.origin + route
  } catch {
    return ''
  }
}

// A server may put credentials in arbitrary positional arguments, with no
// recognizable prefix. Keep the option names and arity of saved commands only.
export function mcpCommandPreview(config: McpServerConfig) {
  const command = config.command?.trim() ?? ''
  return {
    command: /[\r\n]|\s-\S|:\/\//.test(command) || sensitiveText.test(command) ? hidden : command,
    args: (config.args ?? []).map(arg => {
      const flag = /^(--[a-z][\w-]{0,48}|-[a-z])($|=)/i.exec(arg)
      if (!flag) return hidden
      return flag[2] ? flag[1] + '=' + hidden : flag[1]!
    })
  }
}

// Protect the preview used by approval and audit, leaving the original
// argument object intact for validation, execution and replay identity.
export function mcpArgumentPreview(args: Record<string, unknown>): string {
  let remaining = 64
  function preview(value: unknown, depth: number): unknown {
    if (--remaining < 0 || depth > 5) return '…'
    if (typeof value === 'string') {
      if (/^https?:\/\//i.test(value)) return mcpEndpoint(value) || hidden
      if (sensitiveText.test(value) || /https?:\/\/|--(?:api-key|token|password|secret)\s/i.test(value)) return hidden
      return value.length > 260 ? value.slice(0, 260) + '…' : value
    }
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.slice(0, 16).map(item => preview(item, depth + 1))
    const result: Record<string, unknown> = Object.create(null)
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      if (remaining <= 0) { result['…'] = '…'; break }
      if (sensitiveKey.test(key) || /^(?:args|argv|env|headers|auth|pwd|passphrase|pin|otp|signature)$/i.test(key)) {
        result[key] = hidden
        remaining--
      } else {
        result[key] = preview((value as Record<string, unknown>)[key], depth + 1)
      }
    }
    return result
  }
  return JSON.stringify(preview(args, 0))
}

// Do not echo arbitrary transport exceptions containing argv, URLs or headers.
export function mcpConnectionError(detail = '') {
  if (/\b(?:401|403)\b/.test(detail)) return 'MCP authentication or authorization failed. Check the server settings.'
  if (/\b(?:ETIMEDOUT|timeout|timed out)\b/i.test(detail)) return 'MCP connection timed out.'
  return 'MCP connection failed. Check the server in Settings → Extensions.'
}
