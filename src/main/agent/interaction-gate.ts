interface InteractionScope {
  threadId: string
  messageId: string
}

export interface InteractionRequest extends InteractionScope {
  toolCallId: string
}

type Cancelled = { outcome: 'cancelled' }
type Rejected = { accepted: false; error: string }

interface Waiting<Context, Outcome> {
  context: Context
  resolve: (outcome: Outcome | Cancelled) => void
}

function keyOf(toolCallId: string, scope: InteractionScope): string {
  return JSON.stringify([scope.threadId, scope.messageId, toolCallId])
}

export abstract class InteractionGate<
  Context extends InteractionRequest,
  Outcome,
  Receipt extends { accepted: boolean }
> {
  private readonly pending = new Map<string, Waiting<Context, Outcome>>()
  // Store only the renderer-facing receipt. Secret inputs and handles must not be cached here.
  private readonly completed = new Map<string, { threadId: string; receipt: Receipt }>()

  protected constructor(private readonly errors: { expired: string; wrongScope: string }) {}

  isActive(toolCallId: string, scope?: InteractionScope): boolean {
    if (scope !== undefined) return !!scope && this.pending.has(keyOf(toolCallId, scope))
    for (const { context } of this.pending.values()) {
      if (context.toolCallId === toolCallId) return true
    }
    return false
  }

  waitForResponse(context: Context, signal?: AbortSignal): Promise<Outcome | Cancelled> {
    const key = keyOf(context.toolCallId, context)
    // A duplicate request cannot take over a live prompt or reuse a previous answer.
    if (signal?.aborted || this.pending.has(key) || this.completed.has(key)) {
      return Promise.resolve({ outcome: 'cancelled' })
    }
    return new Promise(resolve => {
      const abort = () => {
        if (this.pending.get(key) !== waiting) return
        this.pending.delete(key)
        waiting.resolve({ outcome: 'cancelled' })
      }
      const waiting: Waiting<Context, Outcome> = {
        context,
        resolve: outcome => {
          signal?.removeEventListener('abort', abort)
          resolve(outcome)
        }
      }
      this.pending.set(key, waiting)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  protected settle(
    input: InteractionRequest,
    validate: (context: Context) => Rejected | { outcome: Outcome; receipt: Receipt }
  ): Receipt | Rejected {
    const key = keyOf(input.toolCallId, input)
    const previous = this.completed.get(key)
    if (previous) return { ...previous.receipt }
    const waiting = this.pending.get(key)
    if (!waiting) {
      const error = this.isActive(input.toolCallId) ? this.errors.wrongScope : this.errors.expired
      return { accepted: false, error }
    }

    const answer = validate(waiting.context)
    if ('error' in answer) return answer
    this.pending.delete(key)
    this.completed.set(key, { threadId: input.threadId, receipt: { ...answer.receipt } })
    waiting.resolve(answer.outcome)
    return answer.receipt
  }

  private cancelPending(matches: (context: Context) => boolean): void {
    for (const [key, waiting] of this.pending) {
      if (!matches(waiting.context)) continue
      this.pending.delete(key)
      waiting.resolve({ outcome: 'cancelled' })
    }
  }

  clearThread(threadId: string): void {
    this.cancelPending(context => context.threadId === threadId)
    for (const [key, completed] of this.completed) {
      if (completed.threadId === threadId) this.completed.delete(key)
    }
  }

  rejectAllPending(): void {
    this.cancelPending(() => true)
  }

  dispose(): void {
    this.rejectAllPending()
    this.completed.clear()
  }
}
