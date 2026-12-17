import { useCallback, useState } from 'react'
import type { PrimaryNavKey } from '@shared/types'

export interface NavHistoryEntry {
  nav: PrimaryNavKey
  projectId: string | null
  threadId: string | null
}

const INITIAL_ENTRY: NavHistoryEntry = {
  nav: 'chat',
  projectId: null,
  threadId: null
}

export function useNavigationHistory() {
  const [history, setHistory] = useState<NavHistoryEntry[]>([INITIAL_ENTRY])
  const [historyIndex, setHistoryIndex] = useState(0)

  const currentEntry = history[historyIndex] ?? INITIAL_ENTRY

  const navigate = useCallback(
    (next: NavHistoryEntry) => {
      setHistory((prev) => {
        const current = prev[historyIndex]
        if (
          current &&
          current.nav === next.nav &&
          current.projectId === next.projectId &&
          current.threadId === next.threadId
        ) {
          return prev
        }
        return [...prev.slice(0, historyIndex + 1), next]
      })
      setHistoryIndex((idx) => {
        const current = history[idx]
        if (
          current &&
          current.nav === next.nav &&
          current.projectId === next.projectId &&
          current.threadId === next.threadId
        ) {
          return idx
        }
        return idx + 1
      })
    },
    [history, historyIndex]
  )

  const stepTo = useCallback(
    (nextIdx: number): NavHistoryEntry | null => {
      const clamped = Math.max(0, Math.min(history.length - 1, nextIdx))
      setHistoryIndex(clamped)
      return history[clamped] ?? null
    },
    [history]
  )

  return {
    currentEntry,
    canGoBack: historyIndex > 0,
    canGoForward: historyIndex < history.length - 1,
    historyIndex,
    navigate,
    stepTo
  }
}
