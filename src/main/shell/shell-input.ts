import { translate } from '@shared/i18n'
import { EventEmitter, once } from 'node:events'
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
// Only acknowledged frames can safely use more of the 1022-byte macOS PTY queue.
const REMOTE_PYREPL_FRAME_BYTES = 1000
const PYREPL_REDRAW_TIMEOUT_MS = 5_000
const PYREPL_INTERRUPT_GRACE_MS = 250
const PASTE_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/

function isPasteFrame(text: string): boolean {
  return text.startsWith(START) && text.endsWith(END)
}

// A user can start Python inside an existing xterm shell. Require the PyREPL
// bracketed-paste, keypad and cursor sequence, not just a line containing >>>.
function isPyReplPrompt(text: string): boolean {
  return text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\[\?12l$/, '')
    .endsWith('\x1b[?2004h\x1b[?1h\x1b=\x1b[?25l>>> ')
}

function interruptedPaste(): Error {
  return new Error(translate("Python 粘贴未完成，已暂停后续输入。请用 raw 模式发送 Ctrl+C 清空输入后重试。"))
}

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
  remote?: boolean
  interrupt?: () => void
}

// A JS string slice can split a surrogate pair. Bound the actual UTF-8 payload too.
function* chunks(text: string, limit: number, balance = false): Generator<string> {
  if (Buffer.byteLength(text) <= limit) {
    yield text
    return
  }
  const bytes = Buffer.from(text)
  // A tiny final frame can move only the cursor, without repainting any line.
  // Leave room for the three continuation bytes of a four-byte code point.
  const count = balance ? Math.ceil(bytes.length / (limit - 3)) : 0
  for (let start = 0, index = 1; start < bytes.length; index++) {
    let end = balance
      ? Math.floor(bytes.length * index / count)
      : Math.min(start + limit, bytes.length)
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
  private cursorHidden = false
  private hasRedraw = false
  private readonly redraw = new EventEmitter()
  private pasteBatch?: AbortController
  private incompletePaste = false
  private promptTail = ''

  constructor(target: Writable | ((text: string) => void), options: InputOptions) {
    this.target = target
    this.options = options
  }

  observe(channel: 'stdout' | 'stderr', text: string): void {
    if (this.options.tty) {
      const output = this.modeTail + text
      for (const match of output.matchAll(/\x1b\[\?(2004|25)([hl])/g)) {
        if (match.index + match[0].length <= this.modeTail.length) continue
        const enabled = match[2] === 'h'
        if (match[1] === '2004') {
          this.bracketed = enabled
          this.cursorHidden = false
          this.hasRedraw = false
          if (!enabled) this.redraw.emit('done', false)
        } else if (this.bracketed) {
          if (enabled && this.cursorHidden) {
            this.hasRedraw ||= Boolean(this.options.python) ||
              isPyReplPrompt(output.slice(Math.max(0, match.index - 128), match.index))
            if (this.hasRedraw) this.redraw.emit('done', true)
          }
          this.cursorHidden = !enabled
        }
      }
      this.modeTail = output.slice(-128)
    } else if (this.options.python && channel === 'stderr') {
      this.promptTail = (this.promptTail + text).slice(-4)
    }
  }

  close(): void {
    this.closed.abort()
  }

  write(text: string, mode: ShellInputMode = 'raw', onAccepted?: () => void): Promise<void> {
    // Ctrl+C must also invalidate an Enter already queued behind the paste.
    if (mode === 'raw' && text === '\x03') {
      this.pasteBatch?.abort()
      this.pasteBatch = undefined
    } else if (this.hasRedraw && (mode === 'paste' || isPasteFrame(text))) {
      this.pasteBatch ??= new AbortController()
    }
    const batch = this.pasteBatch
    const send = () => {
      batch?.signal.throwIfAborted()
      return this.send(text, mode, onAccepted)
    }
    const job = this.pending ? this.pending.then(send, send) : send()
    this.pending = job
    const clear = () => {
      if (this.pending === job) {
        this.pending = undefined
        this.pasteBatch = undefined
      }
    }
    job.then(clear, clear)
    return job
  }

  private async writeChunk(chunk: string, signal: AbortSignal, onAccepted?: () => void): Promise<void> {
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
    if (blocked) await once(blocked, 'drain', { signal })
  }

  // PyREPL 3.14 decodes each PTY read separately. A backed-up macOS PTY can
  // split a code point at byte 1022 even if every outbound write is valid UTF-8.
  // Keep one small, complete paste in flight until PyREPL finishes its redraw.
  private async pastePython(text: string, onAccepted?: () => void): Promise<void> {
    const batch = this.pasteBatch ??= new AbortController()
    const frameBytes = this.options.remote ? REMOTE_PYREPL_FRAME_BYTES : PTY_CHUNK_BYTES
    for (const chunk of chunks(text, frameBytes - START.length - END.length, true)) {
      batch.signal.throwIfAborted()
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), PYREPL_REDRAW_TIMEOUT_MS)
      const signal = AbortSignal.any([this.closed.signal, deadline.signal])
      // Stop scheduling frames immediately. Interrupting PyREPL in the middle
      // of a read can leave its decoder in an invalid state, so allow one
      // outstanding redraw to finish without waiting for a stalled terminal.
      let grace: NodeJS.Timeout | undefined
      const cancel = () => { grace = setTimeout(() => deadline.abort(), PYREPL_INTERRUPT_GRACE_MS) }
      batch.signal.addEventListener('abort', cancel, { once: true })
      try {
        const [[drawn]] = await Promise.all([
          once(this.redraw, 'done', { signal }),
          this.writeChunk(START + chunk + END, signal, onAccepted)
        ])
        batch.signal.throwIfAborted()
        onAccepted = undefined
        if (!drawn || !this.bracketed) throw interruptedPaste()
      } catch (error) {
        // A queued Enter must never submit a partially delivered command.
        this.incompletePaste = true
        batch.signal.throwIfAborted()
        if (deadline.signal.aborted) throw interruptedPaste()
        throw error
      } finally {
        batch.signal.removeEventListener('abort', cancel)
        clearTimeout(grace)
        clearTimeout(timer)
        deadline.abort()
      }
    }
  }

  private async send(text: string, mode: ShellInputMode, onAccepted?: () => void): Promise<void> {
    const { tty, python, interrupt } = this.options
    const { signal } = this.closed
    signal.throwIfAborted()
    if (!text) return
    if (/[\ud800-\udfff]/u.test(text)) throw new Error(translate("输入包含不完整的 Unicode 字符"))
    if (this.incompletePaste) {
      if (mode !== 'raw' || text !== '\x03') throw interruptedPaste()
      await this.writeChunk(text, signal, onAccepted)
      this.incompletePaste = false
      return
    }

    if (mode === 'code') {
      if (tty || !python) throw new Error(translate("代码模式需要独立的 python3 -i 会话，请设置 tty: false"))
      if (this.promptTail !== '>>> ') throw new Error(translate("Python 尚未返回主提示符，请先轮询或用 raw 完成交互输入"))
      // A single ASCII line survives arbitrary pipe/SSH packet boundaries and source quotes.
      text = pythonSubmission(text)
    } else if (mode === 'paste') {
      if (!tty || !this.bracketed) throw new Error(translate("当前终端未启用括号粘贴模式，请使用 raw 或 Python 代码模式"))
      if (PASTE_CONTROL.test(text)) {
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
    const paste = tty && isPasteFrame(text)
    if (paste && this.hasRedraw && Buffer.byteLength(text) > PTY_CHUNK_BYTES && /[^\x00-\x7f]/.test(text)) {
      const payload = text.slice(START.length, -END.length)
      if (!PASTE_CONTROL.test(payload)) return this.pastePython(payload, onAccepted)
    }
    for (const chunk of chunks(text, tty ? PTY_CHUNK_BYTES : PIPE_CHUNK_BYTES)) {
      await this.writeChunk(chunk, signal, onAccepted)
      onAccepted = undefined
      // node-pty exposes no drain event. Pace large writes and separate a following
      // Enter from the paste terminator so PyREPL won't consume it as pasted text.
      if (tty && (paste || text.length !== chunk.length)) await delay(4, undefined, { signal })
    }
  }
}
