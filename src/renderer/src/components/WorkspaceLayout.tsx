import { Activity, type CSSProperties, type ReactNode } from 'react'
import type { getDrawerLayout } from '../utils/drawer-layout'

interface WorkspaceLayoutProps {
  integratedTitleBar: boolean
  layout: ReturnType<typeof getDrawerLayout>
  drawerOpen: boolean
  drawerFullscreen: boolean
  resizingSidebar: boolean
  resizingDrawer: boolean
  drawerSnapAnimating?: boolean
  onResizeSidebar: () => void
  onResizeDrawer: () => void
  onResetDrawer: () => void
  titleBar: ReactNode
  settings: ReactNode
  sidebar: ReactNode
  drawer: ReactNode
  children: ReactNode
}

function ResizeHandle({ label, active, onStart, onReset }: {
  label: string
  active: boolean
  onStart: () => void
  onReset?: () => void
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      onDoubleClick={onReset}
      onMouseDown={(event) => {
        event.preventDefault()
        onStart()
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
      }}
      className="app-no-drag group relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize"
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-3 left-1/2 -translate-x-1/2 rounded-full transition-opacity duration-200 ${
          active ? 'w-[1.5px] opacity-100' : 'w-[1px] opacity-0 group-hover:opacity-100'
        }`}
        style={{
          background: active
            ? 'linear-gradient(to bottom, transparent 0%, color-mix(in srgb, var(--ink-primary) 52%, transparent) 18%, color-mix(in srgb, var(--ink-primary) 52%, transparent) 82%, transparent 100%)'
            : 'linear-gradient(to bottom, transparent 0%, color-mix(in srgb, var(--ink-secondary) 55%, transparent) 18%, color-mix(in srgb, var(--ink-secondary) 55%, transparent) 82%, transparent 100%)'
        }}
      />
    </div>
  )
}

const slide = '220ms cubic-bezier(0.22, 1, 0.36, 1)'

export function WorkspaceLayout({
  integratedTitleBar, layout, drawerOpen, drawerFullscreen, resizingSidebar, resizingDrawer,
  drawerSnapAnimating = false,
  onResizeSidebar, onResizeDrawer, onResetDrawer, titleBar, settings, sidebar, drawer, children
}: WorkspaceLayoutProps) {
  const { leftVisible, sidebarWidthPx, drawerWidth } = layout
  return (
    <>
      {!integratedTitleBar && titleBar}
      <div className="relative flex min-h-0 flex-1 overflow-clip">
        {settings && <div className="absolute inset-0 z-30">{settings}</div>}
        <div
          aria-hidden={!!settings}
          inert={!!settings}
          className={`flex min-h-0 flex-1 overflow-clip ${settings ? 'invisible' : ''}`}
          style={{
            '--sidebar-width': `${leftVisible ? sidebarWidthPx : 0}px`,
            transition: resizingSidebar ? 'none' : `--sidebar-width ${slide}`
          } as CSSProperties}
        >
          <div className="flex w-[var(--sidebar-width)] shrink-0 flex-col">
            {integratedTitleBar && titleBar}
            <div aria-hidden={!leftVisible} inert={!leftVisible} className="min-h-0 flex-1 overflow-hidden">
              <div
                className="h-full"
                style={{
                  width: sidebarWidthPx,
                  opacity: leftVisible ? 1 : 0,
                  transform: leftVisible ? 'none' : 'translateX(-12px)',
                  transition: `opacity 180ms ease, transform ${slide}`
                }}
              >
                {sidebar}
              </div>
            </div>
          </div>
          {leftVisible && (
            <ResizeHandle label="拖动调整左侧边栏宽度" active={resizingSidebar} onStart={onResizeSidebar} />
          )}

          {/* Allow chat popovers to extend over the sidebar. Only a full-width drawer needs clipping. */}
          <div className={`flex min-h-0 min-w-0 flex-1 bg-[var(--bg-canvas)] ${
            integratedTitleBar ? 'mac-workspace' : ''
          } ${drawerFullscreen || drawerSnapAnimating ? 'overflow-clip' : ''}`}>
            <div
              className={
                drawerFullscreen || drawerSnapAnimating
                  ? 'min-h-0 min-w-0 flex-1 overflow-hidden'
                  : 'flex min-h-0 min-w-0 flex-1 flex-col'
              }
            >
              <div
                className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
                style={
                  drawerFullscreen || drawerSnapAnimating
                    ? {
                        width: `calc(100vw - var(--sidebar-width) - ${drawerWidth}px)`,
                        transform: drawerFullscreen ? 'translateX(-40px)' : 'translateX(0)',
                        opacity: drawerFullscreen ? 0 : 1,
                        transition: `transform ${slide}, opacity 180ms ease`
                      }
                    : undefined
                }
              >
                <Activity mode={drawerFullscreen && !drawerSnapAnimating ? 'hidden' : 'visible'}>
                  {children}
                </Activity>
              </div>
            </div>
            {drawerOpen && !drawerFullscreen && (
              <ResizeHandle
                label="拖动调整右侧面板宽度"
                active={resizingDrawer}
                onStart={onResizeDrawer}
                onReset={onResetDrawer}
              />
            )}
            <div
              aria-hidden={!drawerOpen}
              inert={!drawerOpen}
              className="shrink-0"
              style={{
                width: drawerFullscreen ? '100%' : drawerWidth,
                marginRight: drawerOpen ? 0 : -drawerWidth,
                transition: resizingSidebar
                  ? 'none'
                  : resizingDrawer
                    ? `margin-right ${slide}`
                    : `width ${slide}, margin-right ${slide}`
              }}
            >
              {drawer}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
