import { translate } from '@shared/i18n'
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface AppErrorBoundaryProps {
  children: ReactNode
}

interface AppErrorBoundaryState {
  error: Error | null
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[renderer] uncaught interface error', error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children

    return (
      <div
        className="flex h-dvh w-screen items-center justify-center p-6"
        style={{
          backgroundColor: 'var(--bg-canvas, #1c1c1f)',
          color: 'var(--ink-primary, #e5e7eb)'
        }}
      >
        <div
          role="alert"
          className="w-full max-w-[480px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          <h1 className="text-[17px] font-semibold">{translate("主界面渲染异常")}</h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">{translate("界面发生了未处理的错误。重新加载应用界面通常可以恢复。")}</p>
          <pre className="mt-3 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-subtle)] p-2.5 font-mono text-[12px] text-[var(--ink-secondary)]">
            {this.state.error.message}
          </pre>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                const errorText = `${this.state.error?.stack ?? this.state.error?.message ?? ''}`
                void navigator.clipboard?.writeText(errorText).catch(() => {})
              }}
              className="rounded-lg px-3 py-1.5 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >{translate("复制错误信息")}</button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[13px] font-medium text-[var(--accent-ink)] transition-opacity hover:opacity-90"
            >{translate("重新加载界面")}</button>
          </div>
        </div>
      </div>
    )
  }
}
