import { jsonSchema, tool, type JSONSchema7, type ToolSet } from 'ai'
import type { CallToolResult } from '@ai-sdk/mcp'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentToolExecutor } from '../agent/tool-runtime'
import { truncateText } from '../agent/tool-runtime'
import { getSessionTmpRoot } from '../local/resource-library'
import type { McpToolBinding } from './mcp-client-manager'
import { translate } from '@shared/i18n'

const MAX_MCP_RESULT_CHARS = 24_000
const MAX_MCP_FILE_CHARS = 32_000_000
const MCP_OUTPUT_FILE_THRESHOLD_CHARS = 4_000
const MCP_OUTPUT_PREVIEW_CHARS = 600

function sanitizeToolSegment(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return normalized.slice(0, 22) || 'server'
}

function createToolKey(
  binding: McpToolBinding,
  used: Set<string>
): string {
  const base = `mcp_${sanitizeToolSegment(binding.serverName)}_${sanitizeToolSegment(binding.name)}`.slice(
    0,
    56
  )
  let candidate = base || 'mcp_tool'
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 52)}_${suffix}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

function formatMcpResult(
  result: CallToolResult,
  maxChars = MAX_MCP_RESULT_CHARS
): string {
  const sections: string[] = []
  const content: unknown[] = Array.isArray(result.content) ? result.content : []
  for (const rawItem of content) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as Record<string, unknown>
    if (item.type === 'text') {
      const text = typeof item.text === 'string' ? item.text : ''
      if (text.trim()) sections.push(text)
      continue
    }
    if (item.type === 'resource') {
      const resource =
        item.resource && typeof item.resource === 'object'
          ? (item.resource as Record<string, unknown>)
          : {}
      const uri = typeof resource.uri === 'string' ? resource.uri : 'unknown'
      if (typeof resource.text === 'string' && resource.text) {
        sections.push(`[resource ${uri}]\n${resource.text}`)
      } else {
        sections.push(`[resource ${uri}]`)
      }
      continue
    }
    if (item.type === 'resource_link') {
      const name = typeof item.name === 'string' ? item.name : 'resource'
      const uri = typeof item.uri === 'string' ? item.uri : ''
      sections.push(`[resource ${name}] ${uri}`)
      continue
    }
    if (item.type === 'image') {
      const mimeType = typeof item.mimeType === 'string' ? item.mimeType : 'unknown mime type'
      sections.push(`[image content: ${mimeType}]`)
      continue
    }
    sections.push(JSON.stringify(item))
  }
  if (sections.length === 0 && result.structuredContent) {
    sections.push(JSON.stringify(result.structuredContent, null, 2))
  }
  if (sections.length === 0) {
    sections.push(
      result.isError
        ? translate("MCP 工具返回错误，但没有错误详情")
        : translate("MCP 工具已返回空结果")
    )
  }
  return truncateText(sections.join('\n\n'), maxChars)
}

function isJsonText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

function persistMcpOutput(
  executor: AgentToolExecutor,
  binding: McpToolBinding,
  text: string,
  json: boolean
): string {
  const dir = join(getSessionTmpRoot(executor.deps.threadId), 'mcp-results')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  executor.authorizeLocalDirectory(dir)
  const fileName = `${sanitizeToolSegment(binding.serverName)}-${sanitizeToolSegment(binding.name)}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.${json ? 'json' : 'txt'}`
  const filePath = join(dir, fileName)
  writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 })
  return filePath
}

export function createExternalMcpTools(
  executor: AgentToolExecutor,
  bindings: readonly McpToolBinding[]
): ToolSet {
  const tools: ToolSet = {}
  const usedNames = new Set<string>()

  for (const binding of bindings) {
    const toolName = createToolKey(binding, usedNames)
    const schema =
      binding.inputSchema && typeof binding.inputSchema === 'object'
        ? (binding.inputSchema as JSONSchema7)
        : ({ type: 'object', properties: {} } as JSONSchema7)
    const description = `External MCP server "${binding.serverName}" tool "${binding.name}"${
      binding.description ? `: ${binding.description}` : ''
    }`

    tools[toolName] = tool({
      description,
      inputSchema: jsonSchema(schema),
      execute: async (input, options) => {
        const args =
          input && typeof input === 'object' && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : {}
        const argsPreview = truncateText(JSON.stringify(args), 260)
        return executor.runGated({
          toolName,
          toolCallId: options.toolCallId,
          abortSignal: options.abortSignal,
          action: translate("调用外部 MCP {0}/{1} {2}", {
            0: binding.serverName,
            1: binding.name,
            2: argsPreview
          }),
          summary: translate("调用 MCP 工具 {0}", { 0: binding.name }),
          reason: translate("使用外部 MCP 服务「{0}」提供的能力", { 0: binding.serverName }),
          category: binding.readOnly ? 'readonly' : 'mutation',
          hostAlias: `MCP · ${binding.serverName}`,
          audit: true,
          execute: async () => {
            const result = await binding.callTool(args)
            const text = formatMcpResult(result, MAX_MCP_FILE_CHARS)
            const json = isJsonText(text)
            const outputFile =
              text.length >= MCP_OUTPUT_FILE_THRESHOLD_CHARS
                ? persistMcpOutput(executor, binding, text, json)
                : undefined
            return {
              ok: !result.isError,
              text,
              ...(outputFile
                ? {
                    outputFile,
                    outputFormat: json ? 'json' : 'text',
                    outputChars: text.length
                  }
                : {}),
              ...(result.structuredContent
                ? { structuredContent: result.structuredContent }
                : {}),
              ...(result.isError ? { isError: true } : {})
            }
          },
          summarize: (value) =>
            value.ok
              ? translate("已调用 MCP 工具 {0}", { 0: binding.name })
              : translate("MCP 工具 {0} 返回错误", { 0: binding.name })
        })
      },
      toModelOutput: ({ output }) => {
        const value = output as {
          ok?: boolean
          text?: string
          error?: string
          isError?: boolean
          outputFile?: string
          outputFormat?: string
          outputChars?: number
        }
        const text =
          typeof value.text === 'string'
            ? value.text
            : typeof value.error === 'string'
              ? value.error
              : ''
        if (typeof value.outputFile === 'string') {
          return {
            type: 'text' as const,
            value: JSON.stringify({
              ok: value.ok === true,
              ...(value.isError ? { isError: true } : {}),
              outputFile: value.outputFile,
              outputFormat: value.outputFormat ?? 'text',
              outputChars: value.outputChars ?? text.length,
              preview: truncateText(text, MCP_OUTPUT_PREVIEW_CHARS),
              note: translate("完整 MCP 结果已保存到本机会话临时文件。请使用本机 exec_command 执行 Python、jq 或 bash 读取并解析该文件的结构和数据，再精确检索或聚合；不要凭预览手工抄写、猜测或复述完整数据。")
            })
          }
        }
        return {
          type: 'text' as const,
          value: value.ok === false ? text || translate("MCP 工具调用失败") : text
        }
      }
    })
  }

  return tools
}
