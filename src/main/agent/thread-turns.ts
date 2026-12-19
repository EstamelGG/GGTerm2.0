import { randomUUID } from 'node:crypto'
import { experimental_createSteering, type UserModelMessage } from 'ai'
import type { SendMessageInput } from '@shared/ipc'
import type { MessagePart, PendingMessage } from '@shared/types'

type Waiting = { id: string; input: SendMessageInput; mode: PendingMessage['mode'] }
export type SteeringPart = Extract<MessagePart, { type: 'steering' }>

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

// One owner per thread. Only the main process can advance the queue.
export class ThreadTurns {
  private readonly active = new Map<string, {
    controller: AbortController
    steering: ReturnType<typeof experimental_createSteering>
  }>()
  private readonly waiting = new Map<string, Waiting[]>()

  constructor(private readonly notify: (threadId: string) => void) {}

  has(threadId: string) {
    return this.active.has(threadId)
  }

  begin(threadId: string) {
    if (this.has(threadId)) throw new Error('当前会话已有任务正在执行')
    const run = { controller: new AbortController(), steering: experimental_createSteering() }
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

  defer(input: SendMessageInput, prompt: string) {
    const run = this.active.get(input.threadId)
    if (!run) throw new Error('当前会话没有运行中的任务')
    const id = randomUUID()
    const mode = run.controller.signal.aborted ? 'paused' : input.mode ?? 'steer'
    const items = this.waiting.get(input.threadId) ?? []
    if (mode === 'steer') {
      // The SDK emits steering-message only when the next step accepts this input.
      void run.steering.steer(userModelMessage(prompt, input.images), { id })
    }
    this.update(input.threadId, [...items, { id, input, mode }])
  }

  accept(threadId: string, id: string): SteeringPart | undefined {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find(item => item.id === id && item.mode === 'steer')
    if (!item) return
    this.update(threadId, items.filter(entry => entry !== item))
    return { type: 'steering', id, text: item.input.content, images: item.input.images }
  }

  remove(threadId: string, id: string, resend: boolean) {
    const items = this.waiting.get(threadId) ?? []
    const item = items.find(item => item.id === id)
    if (!item || item.mode === 'steer') return
    if (resend && (item.mode !== 'paused' || this.has(threadId))) return
    this.update(threadId, items.filter(entry => entry !== item))
    return resend ? item.input : undefined
  }

  pause(threadId: string) {
    const items = this.waiting.get(threadId)
    if (items?.length) this.update(threadId, items.map(item => ({ ...item, mode: 'paused' })))
  }

  finish(threadId: string, failed: boolean): SendMessageInput | undefined {
    const run = this.active.get(threadId)
    if (!run) return
    this.active.delete(threadId)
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

  clear(threadId: string) {
    this.waiting.delete(threadId)
    this.stop(threadId)
  }

  updateApprovalPolicy(policy: SendMessageInput['approvalPolicy']) {
    for (const items of this.waiting.values()) {
      for (const item of items) item.input.approvalPolicy = policy
    }
  }
}
