const IME_GUARD_STATE = Symbol.for('ggterm2.ime-submit-guard')
const COMPOSITION_END_GRACE_MS = 50

interface ImeGuardState {
  activeCompositions: number
  lastCompositionEndAt: number
}

function isRecentCompositionEnd(state: ImeGuardState): boolean {
  return performance.now() - state.lastCompositionEndAt < COMPOSITION_END_GRACE_MS
}

function isCompositionKeyDown(event: KeyboardEvent, state: ImeGuardState): boolean {
  if (event.isComposing || event.keyCode === 229 || state.activeCompositions > 0) {
    return true
  }
  return event.key === 'Enter' && isRecentCompositionEnd(state)
}

export function installGlobalImeGuard(target: Window = window): void {
  const holder = target as unknown as Record<symbol, ImeGuardState | undefined>
  if (holder[IME_GUARD_STATE]) return

  const state: ImeGuardState = {
    activeCompositions: 0,
    lastCompositionEndAt: Number.NEGATIVE_INFINITY
  }
  holder[IME_GUARD_STATE] = state

  target.addEventListener(
    'compositionstart',
    () => {
      state.activeCompositions += 1
    },
    true
  )
  target.addEventListener(
    'compositionend',
    () => {
      state.activeCompositions = Math.max(0, state.activeCompositions - 1)
      state.lastCompositionEndAt = performance.now()
    },
    true
  )
  target.addEventListener(
    'keydown',
    (event) => {
      if (!isCompositionKeyDown(event, state)) return
      event.stopImmediatePropagation()
    },
    true
  )
  target.addEventListener(
    'submit',
    (event) => {
      if (state.activeCompositions === 0 && !isRecentCompositionEnd(state)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    true
  )
  target.addEventListener('blur', () => {
    state.activeCompositions = 0
  })
}
