import { translate } from '@shared/i18n'
import { Activity, type CSSProperties, type ReactNode } from 'react'
import { DRAWER_MIN_WIDTH, SIDEBAR_MIN_WIDTH, type getDrawerLayout } from '../utils/drawer-layout'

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
  onSetSidebarWidth: (width: number) => void
  onSetDrawerWidth: (width: number) => void
  onResetDrawer: () => void
  titleBar: ReactNode
  sidebar: ReactNode
  drawer: ReactNode
  children: ReactNode
}

function ResizeHandle({ label, active, onStart, onReset, width, min, max, onChange, right }: {
  label: string
  active: boolean
  onStart: () => void
  onReset?: () => void
  width: number
  min: number
  max: number
  onChange: (width: number) => void
  right?: boolean
}) {
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
        const step = (event.shiftKey ? 40 : 10) * (right ? -1 : 1)
        switch (event.key) {
          case 'ArrowLeft': onChange(Math.max(min, Math.min(max, width - step))); break
          case 'ArrowRight': onChange(Math.max(min, Math.min(max, width + step))); break
          case 'Home': onChange(min); break
          case 'End': onChange(max); break
          default: return
        }
        event.preventDefault()
        event.stopPropagation()
      }}
      onDoubleClick={onReset}
      onMouseDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        onStart()
      }}
      className="app-no-drag group relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
  onResizeSidebar, onResizeDrawer, onSetSidebarWidth, onSetDrawerWidth, onResetDrawer,
  titleBar, sidebar, drawer, children
}: WorkspaceLayoutProps) {
  const { leftVisible, sidebarWidthPx, drawerWidth } = layout
  return (
    <>
      {!integratedTitleBar && titleBar}
      <div className="relative flex min-h-0 flex-1 overflow-clip">
        <div
          className="flex min-h-0 flex-1 overflow-clip"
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
            <ResizeHandle
              label={translate("拖动调整左侧边栏宽度")}
              active={resizingSidebar}
              onStart={onResizeSidebar}
              width={sidebarWidthPx}
              min={SIDEBAR_MIN_WIDTH}
              max={layout.maxSidebarWidth}
              onChange={onSetSidebarWidth}
            />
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
                label={translate("拖动调整右侧面板宽度")}
                active={resizingDrawer}
                onStart={onResizeDrawer}
                onReset={onResetDrawer}
                right
                width={drawerWidth}
                min={DRAWER_MIN_WIDTH}
                max={layout.maxDrawerWidth}
                onChange={onSetDrawerWidth}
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
