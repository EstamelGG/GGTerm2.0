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

export class ShellSessionBuffer {
  private buffer = ''
  private closed = false
  private readonly waiters = new Set<() => void>()

  constructor(private readonly maxBufferedChars = 240_000) {}

  append(chunk: string | Buffer): void {
    if (this.closed && chunk.length === 0) return
    const text = sanitizeTerminalOutput(
      typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    )
    if (!text) return
    this.buffer += text
    if (this.buffer.length > this.maxBufferedChars) {
      this.buffer = this.buffer.slice(this.buffer.length - this.maxBufferedChars)
    }
    this.notifyWaiters()
  }

  markClosed(): void {
    this.closed = true
    this.notifyWaiters()
  }

  isClosed(): boolean {
    return this.closed
  }

  hasPendingOutput(): boolean {
    return this.buffer.length > 0
  }

  async waitForOutput(timeoutMs: number): Promise<void> {
    if (this.closed || this.buffer.length > 0 || timeoutMs <= 0) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.waiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      this.waiters.add(finish)
    })
  }

  take(maxChars = 12_000): string {
    if (!this.buffer) return ''
    const limit = Math.max(200, maxChars)
    let output = this.buffer
    this.buffer = ''
    if (output.length > limit) {
      const dropped = output.length - limit
      output = `...[已截断较早的 ${dropped} 个字符]\n${output.slice(-limit)}`
    }
    return output
  }

  private notifyWaiters(): void {
    for (const waiter of Array.from(this.waiters)) {
      waiter()
    }
  }
}
