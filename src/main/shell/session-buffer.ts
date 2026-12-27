import { translate } from '@shared/i18n'
import { StringDecoder } from 'node:string_decoder'
import type { CapturedOutput } from './types'

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g
const OSC_PATTERN = /\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g

function collapseCarriageReturns(line: string): string {
  if (!line.includes('\r')) return line
  let rendered = ''
  for (const segment of line.split('\r')) {
    rendered = segment + rendered.slice(segment.length)
  }
  return rendered.replace(/[ \t]+$/, '')
}

export function sanitizeTerminalOutput(value: string): string {
  const withoutOsc = value.replace(OSC_PATTERN, '').replace(ANSI_PATTERN, '')
  return withoutOsc
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(collapseCarriageReturns)
    .join('\n')
}

export type ShellBufferChannel = 'terminal' | 'agent'

export class ShellSessionBuffer {
  private terminalBuffer = ''
  private agentBuffer = ''
  private agentTruncated = false
  private closed = false
  private readonly decoder = new StringDecoder('utf8')
  private readonly terminalWaiters = new Set<() => void>()
  private readonly agentWaiters = new Set<() => void>()

  private readonly maxTerminalChars: number
  private readonly maxAgentChars: number

  constructor(maxTerminalChars = 1_000_000, maxAgentChars = 400_000) {
    this.maxTerminalChars = maxTerminalChars
    this.maxAgentChars = maxAgentChars
  }

  append(chunk: string | Buffer): void {
    if (this.closed && chunk.length === 0) return
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    if (!text) return
    if (this.maxTerminalChars > 0) {
      this.terminalBuffer += text
      if (this.terminalBuffer.length > this.maxTerminalChars) {
        this.terminalBuffer = this.terminalBuffer.slice(
          this.terminalBuffer.length - this.maxTerminalChars
        )
      }
      this.notifyWaiters('terminal')
    }
    if (this.maxAgentChars > 0) {
      this.agentBuffer += text
      if (this.agentBuffer.length > this.maxAgentChars) {
        this.agentTruncated = true
        this.agentBuffer = this.agentBuffer.slice(this.agentBuffer.length - this.maxAgentChars)
      }
      this.notifyWaiters('agent')
    }
  }

  markClosed(): void {
    this.closed = true
    this.notifyWaiters('terminal')
    this.notifyWaiters('agent')
  }

  isClosed(): boolean {
    return this.closed
  }

  hasPendingOutput(channel: ShellBufferChannel = 'agent'): boolean {
    return channel === 'terminal'
      ? this.terminalBuffer.length > 0
      : this.agentBuffer.length > 0
  }

  async waitForOutput(timeoutMs: number, channel: ShellBufferChannel = 'agent'): Promise<void> {
    if (this.closed || this.hasPendingOutput(channel) || timeoutMs <= 0) return
    const waiters = channel === 'terminal' ? this.terminalWaiters : this.agentWaiters
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        waiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      waiters.add(finish)
    })
  }

  /** Sanitized output for the Agent tool surface (no cursor-control sequences). */
  take(maxChars = 12_000): string {
    return this.takeAgentOutput(maxChars).output
  }

  takeAgentOutput(maxChars = 12_000): CapturedOutput {
    // Sanitizing ANSI output can conceal an earlier buffer eviction.
    const truncated = this.agentTruncated
    const sanitized = sanitizeTerminalOutput(this.agentBuffer)
    this.agentBuffer = ''
    this.agentTruncated = false
    const limit = Math.max(200, maxChars)
    if (sanitized.length > limit) {
      const dropped = sanitized.length - limit
      return {
        output: translate("...[已截断较早的 {0} 个字符]\n{1}", {
          0: dropped, 1: sanitized.slice(-limit)
        }),
        truncated: true
      }
    }
    return truncated ? { output: sanitized, truncated } : { output: sanitized }
  }

  async readRaw(waitMs = 0, maxChars = 200_000): Promise<{ output: string; closed: boolean }> {
    await this.waitForOutput(waitMs, 'terminal')
    const output = this.takeRaw(maxChars)
    // A process can exit while its final output still spans several reads.
    return { output, closed: this.closed && !this.hasPendingOutput('terminal') }
  }

  /** Raw PTY stream for the terminal emulator, preserving ANSI/OSC sequences. */
  takeRaw(maxChars = 200_000): string {
    if (!this.terminalBuffer) return ''
    const limit = Math.max(200, maxChars)
    if (this.terminalBuffer.length <= limit) {
      const output = this.terminalBuffer
      this.terminalBuffer = ''
      return output
    }
    let cut = limit
    const lastCode = this.terminalBuffer.charCodeAt(cut - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut -= 1
    const output = this.terminalBuffer.slice(0, cut)
    this.terminalBuffer = this.terminalBuffer.slice(cut)
    return output
  }

  private notifyWaiters(channel: ShellBufferChannel): void {
    const waiters = channel === 'terminal' ? this.terminalWaiters : this.agentWaiters
    for (const waiter of Array.from(waiters)) {
      waiter()
    }
  }
}
