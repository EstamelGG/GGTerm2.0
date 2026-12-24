import { translate } from '@shared/i18n'
import { createGzip, type Gzip } from 'node:zlib'

const MAX_AUDIT_OUTPUT_CHARS = 32_000_000

export interface CollectedAuditOutput {
  compressed: Buffer
  size: number
  truncated: boolean
}

export class AuditOutputCollector {
  private readonly maxChars: number
  private gzip: Gzip | null = null
  private completion: Promise<Buffer> | null = null
  private readonly chunks: Buffer[] = []
  private size = 0
  private truncated = false

  constructor(maxChars = MAX_AUDIT_OUTPUT_CHARS) {
    this.maxChars = maxChars
  }

  private ensureGzip(): void {
    if (this.gzip) return
    const gzip = createGzip({ level: 6 })
    this.gzip = gzip
    gzip.on('data', (chunk: Buffer) => this.chunks.push(chunk))
    this.completion = new Promise<Buffer>((resolve, reject) => {
      gzip.on('end', () => resolve(Buffer.concat(this.chunks)))
      gzip.on('error', reject)
    })
    void this.completion.catch(() => {})
  }

  append(text: string): void {
    if (!text || this.truncated) return
    this.ensureGzip()
    const remaining = this.maxChars - this.size
    if (remaining <= 0) {
      this.truncated = true
      this.writeTruncationNotice()
      return
    }
    const piece = text.length <= remaining ? text : text.slice(0, remaining)
    this.gzip!.write(piece)
    this.size += piece.length
    if (piece.length < text.length) {
      this.truncated = true
      this.writeTruncationNotice()
    }
  }

  private writeTruncationNotice(): void {
    const notice = translate("\n...[输出超过 {0} 字符上限，后续内容已省略]", { 0: this.maxChars.toLocaleString('en-US') })
    this.gzip?.write(notice)
    this.size += notice.length
  }

  async finish(): Promise<CollectedAuditOutput | null> {
    if (this.size === 0 || !this.gzip || !this.completion) return null
    this.gzip.end()
    const compressed = await this.completion
    return { compressed, size: this.size, truncated: this.truncated }
  }
}
