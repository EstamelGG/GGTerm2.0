import { useEffect, useState, type FormEvent } from 'react'
import type { HostRecord } from '@shared/types'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  RefreshIcon
} from './Icons'
import { formatBrowserTabTitle, normalizeBrowserUrl } from '../utils/browser-url'

interface BrowserPaneProps {
  tabId: string
  url?: string
  sessionHosts: HostRecord[]
  onNavigate: (url: string, title: string) => void
}

export function BrowserPane({ tabId, url, sessionHosts, onNavigate }: BrowserPaneProps) {
  const [addressInput, setAddressInput] = useState(url ?? '')
  const [history, setHistory] = useState<string[]>(url ? [url] : [])
  const [historyIndex, setHistoryIndex] = useState<number>(url ? 0 : -1)
  const [reloadNonce, setReloadNonce] = useState(0)

  useEffect(() => {
    setAddressInput(url ?? '')
    setHistory(url ? [url] : [])
    setHistoryIndex(url ? 0 : -1)
    setReloadNonce(0)
  }, [tabId])

  useEffect(() => {
    if (!url) return
    setAddressInput(url)
    setHistory((prev) => {
      if (prev[historyIndex] === url) return prev
      const trimmed = prev.slice(0, historyIndex + 1)
      return [...trimmed, url]
    })
    setHistoryIndex((idx) => (history[idx] === url ? idx : idx + 1))
  }, [url])

  const activeUrl = historyIndex >= 0 ? (history[historyIndex] ?? url ?? '') : (url ?? '')

  const commitUrl = (raw: string) => {
    const normalized = normalizeBrowserUrl(raw)
    if (!normalized) return
    setAddressInput(normalized)
    onNavigate(normalized, formatBrowserTabTitle(normalized))
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    commitUrl(addressInput)
  }

  const handleBack = () => {
    if (historyIndex <= 0) return
    const nextIdx = historyIndex - 1
    const target = history[nextIdx]
    if (!target) return
    setHistoryIndex(nextIdx)
    setAddressInput(target)
    onNavigate(target, formatBrowserTabTitle(target))
  }

  const handleForward = () => {
    if (historyIndex >= history.length - 1) return
    const nextIdx = historyIndex + 1
    const target = history[nextIdx]
    if (!target) return
    setHistoryIndex(nextIdx)
    setAddressInput(target)
    onNavigate(target, formatBrowserTabTitle(target))
  }

  const quickTargets = [
    ...sessionHosts.slice(0, 3).map((h) => ({
      label: h.alias,
      url: `http://${h.hostname}`
    })),
    { label: 'localhost:8080', url: 'http://localhost:8080' }
  ]

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)]">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-panel)] bg-[var(--bg-subtle)]/60 px-2">
        <button
          type="button"
          onClick={handleBack}
          disabled={historyIndex <= 0}
          aria-label="后退"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={historyIndex >= history.length - 1}
          aria-label="前进"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <ChevronRightIcon size={13} />
        </button>
        <button
          type="button"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={!activeUrl}
          aria-label="刷新"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <RefreshIcon size={12} />
        </button>

        <form onSubmit={handleSubmit} className="min-w-0 flex-1">
          <label htmlFor={`browser-url-${tabId}`} className="sr-only">
            网址
          </label>
          <input
            id={`browser-url-${tabId}`}
            type="text"
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入网址，如 http://127.0.0.1:8080"
            className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)]"
          />
        </form>

        {activeUrl && (
          <a
            href={activeUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="外部打开"
            title="外部打开"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <ExternalLinkIcon size={12} />
          </a>
        )}
      </div>

      {!activeUrl ? (
        <div className="flex flex-1 flex-col items-center justify-center px-5 pb-12 text-center">
          <GlobeIcon size={24} className="text-[var(--ink-secondary)]" />
          <p className="mt-2.5 text-[13.5px] text-[var(--ink-secondary)]">
            输入地址验证部署服务
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {quickTargets.map((item) => (
              <button
                key={item.url}
                type="button"
                onClick={() => commitUrl(item.url)}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 bg-white">
          <iframe
            key={`${activeUrl}-${reloadNonce}`}
            src={activeUrl}
            title={formatBrowserTabTitle(activeUrl)}
            sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
            className="h-full w-full border-0 bg-white"
          />
        </div>
      )}
    </div>
  )
}
