import { translate } from '@shared/i18n'
import { once } from 'node:events'
import type { Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

export const SHELL_INPUT_MODES = ['raw', 'paste', 'code'] as const
export type ShellInputMode = (typeof SHELL_INPUT_MODES)[number]

// Keep each PTY write below the size at which macOS split multibyte input
// in PyREPL tests. Pipes can use larger writes and native backpressure.
const PTY_CHUNK_BYTES = 512
const PIPE_CHUNK_BYTES = 16_384
const START = '\x1b[200~'
const END = '\x1b[201~'

// Handle exceptions inside a private scope. Recent CPython versions otherwise
// echo the entire encoded submission in tracebacks from the outer REPL.
const PYTHON_RUNNER = JSON.stringify(`import sys
try:
    exec(compile(source, '<ggterm>', 'exec'), scope)
except (Exception, KeyboardInterrupt) as err:
    err.__traceback__ = err.__traceback__.tb_next
    sys.excepthook(type(err), err, err.__traceback__)`)

function pythonSubmission(source: string): string {
  const hex = Buffer.from(source, 'utf8').toString('hex')
  return `__import__('builtins').exec(${PYTHON_RUNNER}, {'scope': __import__('builtins').globals(), 'source': b''.fromhex('${hex}').decode('utf-8')})\n`
}

interface InputOptions {
  tty: boolean
  python?: boolean
  interrupt?: () => void
}

// A JS string slice can split a surrogate pair. Bound the actual UTF-8 payload too.
function* chunks(text: string, limit: number): Generator<string> {
  if (Buffer.byteLength(text) <= limit) {
    yield text
    return
  }
  const bytes = Buffer.from(text)
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + limit, bytes.length)
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
    yield bytes.toString('utf8', start, end)
    start = end
  }
}

/** One writer per channel. xterm already frames clipboard pastes before onData. */
export class ShellInput {
  private readonly target: Writable | ((text: string) => void)
  private readonly options: InputOptions
  private readonly closed = new AbortController()
  private pending?: Promise<void>
  private modeTail = ''
  private bracketed = false
  private promptTail = ''

  constructor(target: Writable | ((text: string) => void), options: InputOptions) {
    this.target = target
    this.options = options
  }

  observe(channel: 'stdout' | 'stderr', text: string): void {
    if (this.options.tty) {
      const output = this.modeTail + text
      for (const match of output.matchAll(/\x1b\[\?2004([hl])/g)) {
        this.bracketed = match[1] === 'h'
      }
      this.modeTail = output.slice(-7)
    } else if (this.options.python && channel === 'stderr') {
      this.promptTail = (this.promptTail + text).slice(-4)
    }
  }

  close(): void {
    this.closed.abort()
  }

  write(text: string, mode: ShellInputMode = 'raw', onAccepted?: () => void): Promise<void> {
    const send = () => this.send(text, mode, onAccepted)
    const job = this.pending ? this.pending.then(send, send) : send()
    this.pending = job
    const clear = () => {
      if (this.pending === job) this.pending = undefined
    }
    job.then(clear, clear)
    return job
  }

  private async send(text: string, mode: ShellInputMode, onAccepted?: () => void): Promise<void> {
    const { tty, python, interrupt } = this.options
    const { signal } = this.closed
    signal.throwIfAborted()
    if (!text) return
    if (/[\ud800-\udfff]/u.test(text)) throw new Error(translate("输入包含不完整的 Unicode 字符"))

    if (mode === 'code') {
      if (tty || !python) throw new Error(translate("代码模式需要独立的 python3 -i 会话，请设置 tty: false"))
      if (this.promptTail !== '>>> ') throw new Error(translate("Python 尚未返回主提示符，请先轮询或用 raw 完成交互输入"))
      // A single ASCII line survives arbitrary pipe/SSH packet boundaries and source quotes.
      text = pythonSubmission(text)
    } else if (mode === 'paste') {
      if (!tty || !this.bracketed) throw new Error(translate("当前终端未启用括号粘贴模式，请使用 raw 或 Python 代码模式"))
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) {
        throw new Error(translate("粘贴内容包含终端控制字符"))
      }
      text = START + text.replace(/\r\n?/g, '\n') + END
    } else if (!tty && text === '\x03' && interrupt) {
      interrupt()
      return
    } else if (!tty && python && text === '\x04' && typeof this.target !== 'function') {
      this.target.end()
      return
    }

    this.promptTail = ''
    const paste = tty && text.startsWith(START) && text.endsWith(END)
    for (const chunk of chunks(text, tty ? PTY_CHUNK_BYTES : PIPE_CHUNK_BYTES)) {
      signal.throwIfAborted()
      let blocked: Writable | undefined
      if (typeof this.target === 'function') {
        this.target(chunk)
      } else {
        if (!this.target.writable) throw new Error(translate("输入流已关闭"))
        if (!this.target.write(chunk)) blocked = this.target
      }
      // Log the reviewed input before yielding to output, never the wire format.
      onAccepted?.()
      onAccepted = undefined
      if (blocked) await once(blocked, 'drain', { signal })
      // node-pty exposes no drain event. Pace large writes and separate a following
      // Enter from the paste terminator so PyREPL won't consume it as pasted text.
      if (tty && (paste || text.length !== chunk.length)) await delay(4, undefined, { signal })
    }
  }
}
