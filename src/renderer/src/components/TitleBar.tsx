import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink } from 'lucide-react'
import { getBridge } from '../state/bridge'
import {
  BrandMarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  SidebarToggleIcon
} from './Icons'

type MenuKey = 'file' | 'edit' | 'view' | 'help'

interface MenuItemDef {
  label: string
  action: () => void
  dividerBefore?: boolean
}

interface TitleBarProps {
  children: ReactNode
  isElectronDarwin: boolean
  settingsMode?: boolean
  titleBarContentLeft?: number
  sidebarVisible: boolean
  canGoBack: boolean
  canGoForward: boolean
  onGoBack: () => void
  onGoForward: () => void
  onToggleSidebar: () => void
  onNewChat: () => void
  onNewProject: () => void
  onOpenSettings: () => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  drawerOpen: boolean
  onToggleDrawer: () => void
}

function MinimizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <line x1="1" y1="5" x2="9" y2="5" />
    </svg>
  )
}

function MaximizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <rect x="1" y="1" width="8" height="8" rx="0.5" />
    </svg>
  )
}

function RestoreGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <rect x="1" y="3" width="6" height="6" rx="0.5" />
      <path d="M3 3V1.5C3 1.22 3.22 1 3.5 1H8.5C8.78 1 9 1.22 9 1.5V6.5C9 6.78 8.78 7 8.5 7H7" />
    </svg>
  )
}

function CloseGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" />
    </svg>
  )
}

export function TitleBar({
  children,
  isElectronDarwin,
  settingsMode = false,
  titleBarContentLeft = 184,
  sidebarVisible,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onToggleSidebar,
  onNewChat,
  onNewProject,
  onOpenSettings,
  theme,
  onToggleTheme,
  drawerOpen,
  onToggleDrawer
}: TitleBarProps) {
  const bridge = useMemo(() => getBridge(), [])
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null)
  const [isMaximized, setIsMaximized] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const menuBarRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void bridge.windowIsMaximized().then((value) => {
      if (!cancelled) setIsMaximized(value)
    })
    const unsubscribe = bridge.onWindowMaximizedChange((value) => setIsMaximized(value))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [bridge])

  useEffect(() => {
    if (!openMenu) return
    const onMouseDown = (event: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(event.target as Node)) {
        setOpenMenu(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [openMenu])

  useEffect(() => {
    if (!aboutOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAboutOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [aboutOpen])

  useEffect(() => {
    const showAbout = () => setAboutOpen(true)
    window.addEventListener('ggterm:show-about', showAbout)
    return () => window.removeEventListener('ggterm:show-about', showAbout)
  }, [])

  const menus: Array<{ key: MenuKey; label: string; items: MenuItemDef[] }> = [
    {
      key: 'file',
      label: '文件',
      items: [
        { label: '新建聊天', action: onNewChat },
        { label: '新建项目', action: onNewProject },
        { label: '设置', action: onOpenSettings },
        { label: '退出', action: () => bridge.quitApp(), dividerBefore: true }
      ]
    },
    {
      key: 'edit',
      label: '编辑',
      items: [
        { label: '撤销', action: () => bridge.editAction('undo') },
        { label: '重做', action: () => bridge.editAction('redo') },
        { label: '剪切', action: () => bridge.editAction('cut'), dividerBefore: true },
        { label: '复制', action: () => bridge.editAction('copy') },
        { label: '粘贴', action: () => bridge.editAction('paste') },
        { label: '全选', action: () => bridge.editAction('select-all') }
      ]
    },
    {
      key: 'view',
      label: '视图',
      items: [
        {
          label: sidebarVisible ? '隐藏左侧边栏' : '显示左侧边栏',
          action: onToggleSidebar
        },
        {
          label: drawerOpen ? '隐藏右侧面板' : '显示右侧面板',
          action: onToggleDrawer
        },
        {
          label: theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
          action: onToggleTheme,
          dividerBefore: true
        },
        { label: '切换全屏', action: () => bridge.windowToggleFullscreen() }
      ]
    },
    {
      key: 'help',
      label: '帮助',
      items: [{ label: '关于 GGTerm2.0', action: () => setAboutOpen(true) }]
    }
  ]

  const navButtonClass =
    'inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 disabled:hover:bg-transparent'

  return (
    <>
      <header
        className={`app-drag-region relative z-50 flex h-10 shrink-0 items-center justify-between bg-[var(--bg-sidebar)] select-none ${
          isElectronDarwin ? 'pl-[90px]' : 'border-b border-[var(--border-panel)] pl-2'
        } pr-0`}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('button')) return
          bridge.windowToggleMaximize()
        }}
      >
        {isElectronDarwin && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 right-0 z-0 rounded-tl-[12px] bg-[var(--bg-canvas)] ${
              sidebarVisible ? 'border-l border-[var(--border-panel)]' : ''
            } ${drawerOpen && !settingsMode ? 'border-b border-[var(--border-panel)]' : ''}`}
            style={{ left: `${sidebarVisible ? titleBarContentLeft : 0}px` }}
          />
        )}
        <div
          ref={menuBarRef}
          className="app-no-drag relative z-10 flex min-w-0 items-center gap-0.5"
        >
          {!settingsMode && (
            <>
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label={sidebarVisible ? '收起侧边栏' : '展开侧边栏'}
                aria-pressed={sidebarVisible}
                title={sidebarVisible ? '收起侧边栏 (⌘B)' : '展开侧边栏 (⌘B)'}
                className={navButtonClass}
              >
                <SidebarToggleIcon size={15} />
              </button>
              <button
                type="button"
                onClick={onGoBack}
                disabled={!canGoBack}
                aria-label="后退"
                title="后退"
                className={navButtonClass}
              >
                <ChevronLeftIcon size={14} />
              </button>
              <button
                type="button"
                onClick={onGoForward}
                disabled={!canGoForward}
                aria-label="前进"
                title="前进"
                className={navButtonClass}
              >
                <ChevronRightIcon size={14} />
              </button>
            </>
          )}

          {!isElectronDarwin && (
            <nav
              aria-label="应用菜单"
              className={`flex items-center gap-0.5 ${settingsMode ? '' : 'ml-1.5'}`}
            >
              {menus.map((menu) => (
              <div key={menu.key} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((cur) => (cur === menu.key ? null : menu.key))}
                  onMouseEnter={() => {
                    if (openMenu) setOpenMenu(menu.key)
                  }}
                  aria-haspopup="menu"
                  aria-expanded={openMenu === menu.key}
                  className={`inline-flex h-7 items-center rounded-md px-2 text-[13px] transition-colors ${
                    openMenu === menu.key
                      ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {menu.label}
                </button>
                {openMenu === menu.key && (
                  <div
                    role="menu"
                    aria-label={`${menu.label}菜单`}
                    className="absolute left-0 top-[calc(100%+4px)] flex w-52 flex-col gap-0.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[13px]"
                    style={{ boxShadow: 'var(--shadow-popover)' }}
                  >
                    {menu.items.map((item) => (
                      <div key={item.label} className="contents">
                        {item.dividerBefore && (
                          <div className="my-0.5 border-t border-[var(--border-hairline)]" />
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenu(null)
                            item.action()
                          }}
                          className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          {item.label}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              ))}
            </nav>
          )}
        </div>

        {isElectronDarwin && (
          <div
            className={`absolute inset-y-0 right-0 z-10 min-w-0 ${
              settingsMode ? 'hidden' : 'flex'
            }`}
            style={{ left: `${titleBarContentLeft}px` }}
          >
            {children}
          </div>
        )}

        {!isElectronDarwin && (
          <div className="app-no-drag flex h-full shrink-0 items-stretch">
            <button
              type="button"
              onClick={() => bridge.windowMinimize()}
              aria-label="最小化"
              title="最小化"
              className="inline-flex h-full w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <MinimizeGlyph />
            </button>
            <button
              type="button"
              onClick={() => bridge.windowToggleMaximize()}
              aria-label={isMaximized ? '向下还原' : '最大化'}
              title={isMaximized ? '向下还原' : '最大化'}
              className="inline-flex h-full w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              {isMaximized ? <RestoreGlyph /> : <MaximizeGlyph />}
            </button>
            <button
              type="button"
              onClick={() => bridge.windowClose()}
              aria-label="关闭"
              title="关闭"
              className="inline-flex h-full w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[#e81123] hover:text-white"
            >
              <CloseGlyph />
            </button>
          </div>
        )}
      </header>

      {aboutOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[130] flex items-center justify-center bg-black/25 p-4"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setAboutOpen(false)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="about-title"
              className="w-full max-w-[340px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <BrandMarkIcon size={24} />
                <h2
                  id="about-title"
                  className="text-[16.5px] font-semibold text-[var(--ink-primary)]"
                >
                  关于 GGTerm2.0
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAboutOpen(false)}
                aria-label="关闭"
                title="关闭"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="mt-4 divide-y divide-[var(--border-hairline)] overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[12.5px]">
              <div className="flex items-center justify-between gap-4 px-3 py-2.5">
                <span className="text-[var(--ink-secondary)]">版本</span>
                <span className="font-mono text-[var(--ink-primary)]">2.0.0</span>
              </div>
              <div className="flex flex-col gap-1.5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="shrink-0 text-[var(--ink-secondary)]">更新地址</span>
                <a
                  href="https://github.com/EstamelGG/GGTerm2.0"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-w-0 items-center gap-1 break-all font-mono text-[var(--accent-link)] hover:underline"
                >
                  <span>https://github.com/EstamelGG/GGTerm2.0</span>
                  <ExternalLink size={12} className="shrink-0" />
                </a>
              </div>
            </div>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
