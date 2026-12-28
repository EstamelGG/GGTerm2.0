import { randomUUID } from 'node:crypto'
import type {
  Experimental_Steering as Steering,
  Experimental_SteeringNotDeliveredReason as SteeringNotDeliveredReason,
  Experimental_SteeringOutcome as SteeringOutcome,
  UserModelMessage
} from 'ai'
import type { SendMessageInput } from '@shared/ipc'
import type { ApprovalPolicy, ChatMessage, MessagePart, PendingMessage } from '@shared/types'

type Waiting = {
  id: string
  input: SendMessageInput
  prompt: string
  mode: PendingMessage['mode']
  freshTurn?: boolean
}
export type SteeringPart = Extract<MessagePart, { type: 'steering' }>
type SteeringEntry = {
  id: string
  message: UserModelMessage
  resolve: (outcome: SteeringOutcome) => void
}

const STEERING_RUN_STARTER = Symbol.for('vercel.ai.steering.start')

export function userModelMessage(text: string, images: SendMessageInput['images']): UserModelMessage {
  if (!images?.length) return { role: 'user', content: text }
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      ...images.map(image => ({
        type: 'file' as const,
        data: { type: 'data' as const, data: image.data },
        mediaType: image.mediaType
      }))
    ]
  }
}

export class CancellableSteering implements Steering {
  private state: 'idle' | 'running' | 'ended' = 'idle'
  private endReason: SteeringNotDeliveredReason = 'finished'
  private pending: SteeringEntry[] = []
  private queued: SteeringEntry[] = []
  private taken: SteeringEntry[] = []
  private outcomes = new Map<string, Promise<SteeringOutcome>>()
  private interruptRequested = false
  private onInterrupt: (() => void) | undefined

  constructor() {
    Object.defineProperty(this, STEERING_RUN_STARTER, {
      value: () => this.startRun(),
      enumerable: false
    })
  }

  steer(
    message: string | UserModelMessage,
    options?: { id?: string; interrupt?: boolean }
  ): Promise<SteeringOutcome> {
    const isNew = options?.id == null || !this.outcomes.has(options.id)
    const outcome = this.add(message, options?.id, this.pending)
    if (options?.interrupt === true && isNew) this.requestInterrupt()
    return outcome
  }

  queue(
    message: string | UserModelMessage,
    options?: { id?: string }
  ): Promise<SteeringOutcome> {
    return this.add(message, options?.id, this.queued)
  }

  cancel(id: string): boolean {
    for (const list of [this.pending, this.queued]) {
      const index = list.findIndex((entry) => entry.id === id)
      if (index === -1) continue
      const [entry] = list.splice(index, 1)
      if (entry) {
        entry.resolve({
          type: 'not-delivered',
          id: entry.id,
          message: entry.message,
          reason: 'removed-by-prepare-step'
        })
      }
      return true
    }
    return false
  }

  edit(id: string, message: UserModelMessage): boolean {
    const entry =
      this.pending.find((item) => item.id === id) ??
      this.queued.find((item) => item.id === id)
    if (!entry) return false
    entry.message = message
    return true
  }

  interrupt(id: string): boolean {
    if (this.state !== 'running') return false
    const exists =
      this.pending.some((entry) => entry.id === id) ||
      this.queued.some((entry) => entry.id === id)
    if (!exists) return false
    this.requestInterrupt()
    return true
  }

  private requestInterrupt(): void {
    if (this.onInterrupt == null) {
      this.interruptRequested = true
      return
    }
    const callback = this.onInterrupt
    this.onInterrupt = undefined
    callback()
  }

  private add(
    message: string | UserModelMessage,
    id: string | undefined,
    target: SteeringEntry[]
  ): Promise<SteeringOutcome> {
    const entryId = id ?? randomUUID()
    const existing = this.outcomes.get(entryId)
    if (existing) return existing
    const userMessage =
      typeof message === 'string' ? ({ role: 'user', content: message } as UserModelMessage) : message
    const outcome: Promise<SteeringOutcome> =
      this.state === 'ended'
        ? Promise.resolve({
            type: 'not-delivered',
            id: entryId,
            message: userMessage,
            reason: this.endReason
          })
        : new Promise<SteeringOutcome>((resolve) => {
            target.push({ id: entryId, message: userMessage, resolve })
          })
    this.outcomes.set(entryId, outcome)
    return outcome
  }

  private startRun() {
    if (this.state !== 'idle') {
      throw new Error(
        'The steering object was already used by a generation. Create a new one for each call.'
      )
    }
    this.state = 'running'
    return {
      hasPendingMessages: () => this.state === 'running' && this.pending.length > 0,
      promoteQueuedMessage: () => {
        if (this.state !== 'running') return false
        const next = this.queued.shift()
        if (!next) return false
        this.pending.push(next)
        return true
      },
      takeMessages: () => {
        if (this.state !== 'running') return []
        this.taken = [...this.taken, ...this.pending]
        this.pending = []
        this.interruptRequested = false
        return this.taken.map((entry) => entry.message)
      },
      watchInterrupt: (onInterrupt: () => void) => {
        if (this.state !== 'running') return () => {}
        if (this.interruptRequested) {
          this.interruptRequested = false
          onInterrupt()
          return () => {}
        }
        this.onInterrupt = onInterrupt
        return () => {
          if (this.onInterrupt === onInterrupt) this.onInterrupt = undefined
        }
      },
      resolveTakenMessages: (options: { stepNumber: number; sentMessages: ReadonlyArray<unknown> }) => {
        void options.sentMessages
        const taken = this.taken
        this.taken = []
        for (const entry of taken) {
          entry.resolve({
            type: 'delivered',
            id: entry.id,
            message: entry.message,
            stepNumber: options.stepNumber
          })
        }
        return taken.map((entry) => ({ id: entry.id, message: entry.message }))
      },
      end: (reason: SteeringNotDeliveredReason) => {
        if (this.state !== 'running') return
        const notDelivered = [...this.taken, ...this.pending, ...this.queued]
        this.taken = []
        this.pending = []
        this.queued = []
        this.state = 'ended'
        this.endReason = reason
        this.interruptRequested = false
        this.onInterrupt = undefined
        for (const entry of notDelivered) {
          entry.resolve({
            type: 'not-delivered',
            id: entry.id,
            message: entry.message,
            reason
          })
        }
      }
    }
  }
}

// One owner per thread. Only the main process can advance the queue.
export class ThreadTurns {
  private readonly active = new Map<string, {
    controller: AbortController
    steering: CancellableSteering
    stopWaiters?: Array<() => void>
    message?: Pick<ChatMessage, 'id' | 'approvalPolicy'>
  }>()
  private readonly waiting = new Map<string, Waiting[]>()

  constructor(private readonly notify: (threadId: string) => void) {}

  has(threadId: string) {
    return this.active.has(threadId)
  }

  ownsMessage(threadId: string, messageId: string): boolean {
    return this.active.get(threadId)?.message?.id === messageId
  }

  isCurrent(threadId: string, controller: AbortController): boolean {
    return this.active.get(threadId)?.controller === controller && !controller.signal.aborted
  }

  setActivePolicy(threadId: string, messageId: string, policy: ApprovalPolicy): void {
    const message = this.active.get(threadId)?.message
    if (message?.id === messageId) message.approvalPolicy = policy
  }

  withActivePolicy(message: ChatMessage): ChatMessage {
    const active = this.active.get(message.threadId)?.message
    return active?.id === message.id ? { ...message, approvalPolicy: active.approvalPolicy } : message
  }

  begin(threadId: string, message?: Pick<ChatMessage, 'id' | 'approvalPolicy'>) {
    if (this.has(threadId)) throw new Error('当前会话已有任务正在执行')
    const run = { controller: new AbortController(), steering: new CancellableSteering(), message }
    this.active.set(threadId, run)
    return run
  }

  pending(threadId: string): PendingMessage[] {
    return (this.waiting.get(threadId) ?? []).map(({ id, mode, input }) => ({
      id, mode, content: input.content, imageCount: input.images?.length ?? 0
    }))
  }

  private update(threadId: string, items: Waiting[]) {
    if (items.length) this.waiting.set(threadId, items)
    else this.waiting.delete(threadId)
    this.notify(threadId)
  }

  defer(input: SendMessageInput, prompt: string, freshTurn = false) {
    const run = this.active.get(input.threadId)
    if (!run) throw new Error('当前会话没有运行中的任务')
    const id = randomUUID()
    const mode = run.controller.signal.aborted ? 'paused' : freshTurn ? 'queue' : input.mode ?? 'steer'
    const items = this.waiting.get(input.threadId) ?? []
    if (mode === 'steer') {
      // The SDK emits steering-message only when the next step accepts this input.
      void run.steering.steer(userModelMessage(prompt, input.images), { id })
    }
    this.update(input.threadId, [...items, { id, input, prompt, mode, freshTurn }])
  }

  accept(threadId: string, id: string): SteeringPart | undefined {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find(item => item.id === id && item.mode === 'steer')
    if (!item) return
    this.update(threadId, items.filter(entry => entry !== item))
    return { type: 'steering', id, text: item.input.content, images: item.input.images }
  }

  remove(threadId: string, id: string, resend: true): SendMessageInput | undefined
  remove(threadId: string, id: string, resend: false): boolean
  remove(threadId: string, id: string, resend: boolean) {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find(item => item.id === id)
    if (!item) return resend ? undefined : false
    if (resend && (item.mode !== 'paused' || this.has(threadId))) return
    if (item.mode === 'steer' && !this.active.get(threadId)?.steering.cancel(id)) return false
    this.update(threadId, items.filter(entry => entry !== item))
    return resend ? item.input : true
  }

  edit(threadId: string, id: string, input: SendMessageInput, prompt: string, freshTurn = false): boolean {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find((entry) => entry.id === id)
    if (!item) return false
    const nextItem: Waiting = { ...item, input, prompt, freshTurn }
    if (item.mode === 'steer') {
      const steering = this.active.get(threadId)?.steering
      if (freshTurn) {
        if (!steering?.cancel(id)) return false
        nextItem.mode = 'queue'
      } else if (!steering?.edit(id, userModelMessage(prompt, input.images))) return false
    }
    this.update(
      threadId,
      items.map((entry) => (entry === item ? nextItem : entry))
    )
    return true
  }

  sendNow(threadId: string, id: string): SendMessageInput | undefined {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find((entry) => entry.id === id)
    if (!item) return undefined
    const run = this.active.get(threadId)
    if (!run) {
      this.update(threadId, items.filter((entry) => entry !== item))
      return item.input
    }
    // An explicit host reference must have its own target gate. Never splice it
    // into an already running turn, even via the queue's send-now shortcut.
    if (item.freshTurn) {
      this.update(threadId, [item, ...items.filter(entry => entry !== item)])
      return
    }
    if (item.mode === 'steer') {
      run.steering.interrupt(id)
      return undefined
    }
    run.steering.steer(userModelMessage(item.prompt, item.input.images), {
      id: item.id,
      interrupt: true
    })
    this.update(
      threadId,
      items.map((entry) =>
        entry === item ? { ...entry, mode: 'steer' as const } : entry
      )
    )
    return undefined
  }

  input(threadId: string, id: string): SendMessageInput | undefined {
    return this.waiting.get(threadId)?.find((item) => item.id === id)?.input
  }

  pause(threadId: string) {
    const items = this.waiting.get(threadId)
    if (items?.length) this.update(threadId, items.map(item => ({ ...item, mode: 'paused' })))
  }

  finish(threadId: string, failed: boolean): SendMessageInput | undefined {
    const run = this.active.get(threadId)
    if (!run) return
    this.active.delete(threadId)
    for (const done of run.stopWaiters ?? []) done()
    const items = this.waiting.get(threadId)
    if (!items) return
    if (failed || run.controller.signal.aborted) {
      this.pause(threadId)
      return
    }
    // A late steer can miss the final step. Give it priority over queued turns.
    const ready = [
      ...items.filter(item => item.mode === 'steer'),
      ...items.filter(item => item.mode === 'queue')
    ]
    const next = ready.shift()
    if (!next) return
    this.update(threadId, [
      ...ready.map(item => ({ ...item, mode: 'queue' as const })),
      ...items.filter(item => item.mode === 'paused')
    ])
    return next.input
  }

  stop(threadId: string) {
    const run = this.active.get(threadId)
    if (!run) return false
    run.controller.abort()
    return true
  }

  stopAndWait(threadId: string): Promise<void> {
    const run = this.active.get(threadId)
    if (!run) return Promise.resolve()
    return new Promise(resolve => {
      run.stopWaiters ??= []
      run.stopWaiters.push(resolve)
      run.controller.abort()
    })
  }

  clear(threadId: string) {
    this.waiting.delete(threadId)
    this.stop(threadId)
  }
}
