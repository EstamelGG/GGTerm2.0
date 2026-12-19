import { Activity, type CSSProperties, type ReactNode } from 'react'
import type { getDrawerLayout } from '../utils/drawer-layout'

interface WorkspaceLayoutProps {
  integratedTitleBar: boolean
  layout: ReturnType<typeof getDrawerLayout>
  drawerOpen: boolean
  drawerFullscreen: boolean
  resizingSidebar: boolean
  resizingDrawer: boolean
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
        className={`pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors ${
          active ? 'bg-[var(--accent)]' : 'bg-transparent group-hover:bg-[var(--border-hairline)]'
        }`}
      />
    </div>
  )
}

const slide = '220ms cubic-bezier(0.22, 1, 0.36, 1)'

export function WorkspaceLayout({
  integratedTitleBar, layout, drawerOpen, drawerFullscreen, resizingSidebar, resizingDrawer,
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
          <div className={`flex min-w-0 flex-1 bg-[var(--bg-canvas)] ${
            integratedTitleBar ? 'mac-workspace' : ''
          } ${drawerFullscreen ? 'overflow-clip' : ''}`}>
            <Activity mode={drawerFullscreen ? 'hidden' : 'visible'}>{children}</Activity>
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
              className={drawerFullscreen ? 'min-w-0 flex-1' : 'shrink-0'}
              style={drawerFullscreen ? undefined : {
                width: drawerWidth,
                marginRight: drawerOpen ? 0 : -drawerWidth,
                transition: resizingDrawer || resizingSidebar
                  ? 'none'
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
