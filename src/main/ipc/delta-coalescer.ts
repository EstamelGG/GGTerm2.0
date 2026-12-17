import type { StreamCoalescedChunk } from '@shared/types'

/**
 * Coalesces high-frequency text, reasoning, and tool-input deltas in the main
 * process before crossing Electron IPC so the renderer stays within a 60fps budget.
 */
export class IpcDeltaCoalescer {
  private readonly buffer = new Map<string, StreamCoalescedChunk>()
  private timer: NodeJS.Timeout | null = null
  private readonly flushIntervalMs: number
  private readonly onFlush: (chunks: StreamCoalescedChunk[]) => void

  constructor(onFlush: (chunks: StreamCoalescedChunk[]) => void, flushIntervalMs = 24) {
    this.onFlush = onFlush
    this.flushIntervalMs = flushIntervalMs
  }

  push(chunk: StreamCoalescedChunk): void {
    if (!chunk.delta) return
    const key = `${chunk.threadId}:${chunk.messageId}:${chunk.partId}:${chunk.kind}`
    const existing = this.buffer.get(key)
    if (existing) {
      existing.delta += chunk.delta
    } else {
      this.buffer.set(key, { ...chunk })
    }

    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.flushIntervalMs)
    }
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.buffer.size === 0) return
    const batch = Array.from(this.buffer.values())
    this.buffer.clear()
    this.onFlush(batch)
  }

  dispose(): void {
    this.flush()
  }
}
