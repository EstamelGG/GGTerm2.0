const BLOCK_SIZE = 16_384
const MAX_CHARS = 1_000_000

/** Recognize only standalone interactive Python commands, never a script or pipeline. */
export function isPythonRepl(command: string): boolean {
  return /^(?:[\w.@+/-]+\/)?python(?:\d+(?:\.\d+)*)?[ \t]+-i$/.test(command.trim())
}

/** Absolute UTF-16 offsets survive eviction of the oldest blocks. */
export class ExecTranscript {
  private blocks: string[] = []
  private start = 0
  private end = 0
  private confirmation = ''
  private readonly pythonPipe: boolean
  private pendingLines: string[] = []

  constructor(command = '', tty = false) {
    this.pythonPipe = !tty && isPythonRepl(command)
  }

  get offset(): number {
    return this.end
  }

  append(text: string, channel?: 'stdout' | 'stderr'): void {
    if (!text) return
    if (this.pendingLines.length && channel !== 'stdout') {
      // Python writes prompts to stderr. Several prompts can arrive together or
      // one prompt can straddle two reads. Interleave input only in the viewer.
      const tail = this.read(Math.max(this.start, this.end - 4)).transcript
      const chunk = tail + text
      let from = tail.length
      for (const match of chunk.matchAll(/(?:>>>|\.\.\.) /g)) {
        const end = match.index + match[0].length
        if (end <= from) continue
        if (match.index && match.index !== from && chunk[match.index - 1] !== '\n') continue
        this.store(chunk.slice(from, end))
        this.store(this.pendingLines.pop()!)
        from = end
        if (!this.pendingLines.length) break
      }
      text = chunk.slice(from)
      if (!text) return
    }
    if (this.confirmation) {
      // Native echo can arrive one character at a time. Never replay both copies.
      const answer = this.confirmation
      this.confirmation = ''
      const visible = text.replace(/^(?:\x1b\[[0-9;]*m)+/, '')
      if (visible && !visible.startsWith(answer) && !visible.startsWith('\x1b')) {
        text = answer + (/^[\r\n]/.test(text) ? '' : '\r\n') + text
      }
    }
    this.store(text)
  }

  private store(text: string): void {
    this.end += text.length
    const last = this.blocks.length - 1
    if (last >= 0 && this.blocks[last]!.length + text.length <= BLOCK_SIZE) {
      this.blocks[last] += text
    } else {
      this.blocks.push(text)
    }
    while (this.end - this.start > MAX_CHARS) {
      const first = this.blocks[0]!
      let drop = this.end - this.start - MAX_CHARS
      if (drop >= first.length) {
        this.start += first.length
        this.blocks.shift()
      } else {
        if (/[\uDC00-\uDFFF]/.test(first.charAt(drop))) drop++
        this.blocks[0] = first.slice(drop)
        this.start += drop
      }
    }
  }

  noteCode(source: string): void {
    this.pendingLines = []
    this.store(source.endsWith('\n') ? source : source + '\n')
  }

  /** Never mirror arbitrary stdin. A real PTY controls its own echo, including secret prompts. */
  noteInput(chars: string): void {
    if (this.pythonPipe && chars && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(chars)) {
      const tail = this.read(Math.max(this.start, this.end - 5)).transcript
      if (/(?:^|\n)(?:>>>|\.\.\.) $/.test(tail)) {
        const lines = chars.replace(/\r\n?/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? []
        // A later line after input()/getpass() may be a hidden response.
        const read = lines.findIndex((line) => /\b(?:input|getpass)\s*\(/.test(line))
        if (read >= 0) lines.length = read + 1
        this.pendingLines = lines.reverse()
        this.store(this.pendingLines.pop()!)
        return
      }
    }
    if (!/^[yn](?:\r\n?|\n)?$/i.test(chars)) return
    const tail = this.read(Math.max(this.start, this.end - 320)).transcript
    const prompt = tail.slice(tail.lastIndexOf('\n') + 1).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    if (/(?:password|passphrase|\bpin\b|密码|口令)/i.test(prompt)) return
    if (
      /[[(]\s*(?:y(?:es)?\s*\/\s*n(?:o)?|n(?:o)?\s*\/\s*y(?:es)?)\s*[\])]\s*[:?：？]?\s*$/i.test(
        prompt
      )
    ) {
      this.confirmation = chars[0]!
    }
  }

  finish(): void {
    this.pendingLines = []
    if (this.confirmation) this.append('\r\n')
  }

  /** Non-consuming snapshot with room to mask secrets before trimming the review prompt. */
  recentOutput(): string {
    return this.read(Math.max(this.start, this.end - BLOCK_SIZE)).transcript
  }

  read(after?: number): { transcript: string; offset: number } {
    const from =
      after !== undefined && Number.isSafeInteger(after) && after >= this.start && after <= this.end
        ? after
        : this.start
    let remaining = this.end - from
    const parts: string[] = []
    for (let i = this.blocks.length - 1; remaining > 0; i--) {
      const block = this.blocks[i]!
      parts.push(block.slice(-remaining))
      remaining -= block.length
    }
    return { transcript: parts.reverse().join(''), offset: this.end }
  }
}
