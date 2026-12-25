import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

const ICON_SCALE = 1.12

function scaledIconSize(size: number): number {
  return Math.round(size * ICON_SCALE)
}

function BaseIcon({ size = 16, children, ...props }: IconProps) {
  const renderedSize = scaledIconSize(size)
  return (
    <svg
      width={renderedSize}
      height={renderedSize}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  )
}

export function SidebarToggleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.25" y="3" width="13.5" height="12" rx="2.25" />
      <line x1="6.75" y1="3" x2="6.75" y2="15" />
    </BaseIcon>
  )
}

export function DrawerToggleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.25" y="3" width="13.5" height="12" rx="2.25" />
      <line x1="11.25" y1="3" x2="11.25" y2="15" />
    </BaseIcon>
  )
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M11 4.5L6.5 9L11 13.5" />
    </BaseIcon>
  )
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M7 4.5L11.5 9L7 13.5" />
    </BaseIcon>
  )
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4.5 7L9 11.25L13.5 7" />
    </BaseIcon>
  )
}

export function FilterIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <line x1="3" y1="5" x2="15" y2="5" />
      <line x1="5.25" y1="9" x2="12.75" y2="9" />
      <line x1="7.5" y1="13" x2="10.5" y2="13" />
    </BaseIcon>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="8" cy="8" r="4.75" />
      <line x1="11.6" y1="11.6" x2="15" y2="15" />
    </BaseIcon>
  )
}

export function ComposeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M10.5 3.25H4.75A1.75 1.75 0 0 0 3 5v8.25A1.75 1.75 0 0 0 4.75 15H13a1.75 1.75 0 0 0 1.75-1.75V7.5" />
      <path d="M13.6 2.9a1.25 1.25 0 0 1 1.75 1.75L9.2 10.8l-2.35.6.6-2.35 6.15-6.15Z" />
    </BaseIcon>
  )
}

export function ClockTaskIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="6" />
      <path d="M9 5.75V9.25L11.25 10.75" />
    </BaseIcon>
  )
}

export function HostNodeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.75" y="3.25" width="12.5" height="4.5" rx="1.25" />
      <rect x="2.75" y="10.25" width="12.5" height="4.5" rx="1.25" />
      <circle cx="5.5" cy="5.5" r="0.6" fill="currentColor" stroke="none" />
      <circle cx="5.5" cy="12.5" r="0.6" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function AuditShieldIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M9 2.5L14.25 4.6V8.8C14.25 12 12 14.35 9 15.5C6 14.35 3.75 12 3.75 8.8V4.6L9 2.5Z" />
      <path d="M6.75 9.1L8.35 10.7L11.5 7.4" />
    </BaseIcon>
  )
}

export function PluginGridIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3" y="3" width="4.75" height="4.75" rx="1.1" />
      <rect x="10.25" y="3" width="4.75" height="4.75" rx="1.1" />
      <rect x="3" y="10.25" width="4.75" height="4.75" rx="1.1" />
      <rect x="10.25" y="10.25" width="4.75" height="4.75" rx="1.1" />
    </BaseIcon>
  )
}

export function SubAgentTreeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="4.25" r="1.75" />
      <circle cx="4.75" cy="13.5" r="1.75" />
      <circle cx="13.25" cy="13.5" r="1.75" />
      <path d="M9 6V9.25M9 9.25L5.7 12M9 9.25L12.3 12" />
    </BaseIcon>
  )
}

export function MetricsPulseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 10.5H5.25L7.1 5.5L9.9 13L11.9 8.75L13.1 10.5H15.5" />
    </BaseIcon>
  )
}

export function ChartIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 15.25H15.5" />
      <path d="M4.5 15.25V10.5" />
      <path d="M8.25 15.25V5.5" />
      <path d="M12 15.25V8.25" />
      <path d="M15.5 15.25V3.75" />
    </BaseIcon>
  )
}

export function PortForwardIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.25 6.5H12.75" />
      <path d="M10.5 4.25L12.75 6.5L10.5 8.75" />
      <path d="M14.75 11.5H5.25" />
      <path d="M7.5 9.25L5.25 11.5L7.5 13.75" />
    </BaseIcon>
  )
}

export function TopologyIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="4" cy="9" r="1.5" />
      <circle cx="14" cy="4.5" r="1.5" />
      <circle cx="14" cy="13.5" r="1.5" />
      <path d="M5.35 8.2L12.65 5.2" />
      <path d="M5.35 9.8L12.65 12.8" />
    </BaseIcon>
  )
}

export function DatabaseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <ellipse cx="9" cy="4.25" rx="4.75" ry="2" />
      <path d="M4.25 4.25V9C4.25 10.1 6.38 11 9 11C11.62 11 13.75 10.1 13.75 9V4.25" />
      <path d="M4.25 9V13.75C4.25 14.85 6.38 15.75 9 15.75C11.62 15.75 13.75 14.85 13.75 13.75V9" />
    </BaseIcon>
  )
}

export function CloudIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M5.25 13.75H13A3 3 0 0 0 13.3 7.8A4.5 4.5 0 0 0 4.55 6.7A3.6 3.6 0 0 0 5.25 13.75Z" />
    </BaseIcon>
  )
}

export function ThreadChatIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.25 4.75A1.75 1.75 0 0 1 5 3h8a1.75 1.75 0 0 1 1.75 1.75v6A1.75 1.75 0 0 1 13 12.5H7.25L4 15v-2.5A1.75 1.75 0 0 1 3.25 10.75v-6Z" />
    </BaseIcon>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <line x1="9" y1="3.75" x2="9" y2="14.25" />
      <line x1="3.75" y1="9" x2="14.25" y2="9" />
    </BaseIcon>
  )
}

export function CloseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <line x1="4.75" y1="4.75" x2="13.25" y2="13.25" />
      <line x1="13.25" y1="4.75" x2="4.75" y2="13.25" />
    </BaseIcon>
  )
}

export function ExpandIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M11 3.25h3.75V7M7 14.75H3.25V11M14.5 3.5L10.5 7.5M3.5 14.5L7.5 10.5" />
    </BaseIcon>
  )
}

export function ArrowUpIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M9 14V4.5M5 8.5L9 4.5L13 8.5" strokeWidth="1.75" />
    </BaseIcon>
  )
}

export function PlayIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6 4.2V13.8L13.6 9L6 4.2Z" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="6" y="6" width="8.5" height="8.5" rx="1.5" />
      <path d="M4.25 11.75H3.75A1.25 1.25 0 0 1 2.5 10.5V3.75A1.25 1.25 0 0 1 3.75 2.5H10.5a1.25 1.25 0 0 1 1.25 1.25v.5" />
    </BaseIcon>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 9.5L7.25 12.75L14 5.5" strokeWidth="1.65" />
    </BaseIcon>
  )
}

export function SettingsGearIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <g transform="scale(0.75)" strokeWidth={1.85}>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </g>
    </BaseIcon>
  )
}

export function SunIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="3" />
      <path d="M9 2.25V3.75M9 14.25V15.75M2.25 9H3.75M14.25 9H15.75M4.2 4.2L5.3 5.3M12.7 12.7L13.8 13.8M13.8 4.2L12.7 5.3M5.3 12.7L4.2 13.8" />
    </BaseIcon>
  )
}

export function MoonIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M14.25 10.75A5.5 5.5 0 1 1 7.25 3.75a4.5 4.5 0 0 0 7 7Z" />
    </BaseIcon>
  )
}

export function MonitorIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.25" y="3" width="13.5" height="9.5" rx="1.75" />
      <line x1="6.25" y1="15" x2="11.75" y2="15" />
      <line x1="9" y1="12.5" x2="9" y2="15" />
    </BaseIcon>
  )
}

export function InfoIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="6.5" />
      <line x1="9" y1="8.25" x2="9" y2="12.5" />
      <circle cx="9" cy="5.75" r="0.85" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function PinIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M10.7 3.05a.85.85 0 0 1 1.2 0l3.05 3.05a.85.85 0 0 1 0 1.2l-1.35 1.35c-.55.55-.8 1.35-.62 2.1l.16.65a.85.85 0 0 1-.22.8l-.62.62a.85.85 0 0 1-1.2 0L5.18 6.9a.85.85 0 0 1 0-1.2l.62-.62a.85.85 0 0 1 .8-.22l.65.16c.75.18 1.55-.07 2.1-.62l1.35-1.35Z" />
      <path d="M7.65 10.35L3.35 14.65" />
    </BaseIcon>
  )
}

export function PinOffIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path
        fill="currentColor"
        d="M10.7 3.05a.85.85 0 0 1 1.2 0l3.05 3.05a.85.85 0 0 1 0 1.2l-1.35 1.35c-.55.55-.8 1.35-.62 2.1l.16.65a.85.85 0 0 1-.22.8l-.62.62a.85.85 0 0 1-1.2 0L5.18 6.9a.85.85 0 0 1 0-1.2l.62-.62a.85.85 0 0 1 .8-.22l.65.16c.75.18 1.55-.07 2.1-.62l1.35-1.35Z"
      />
      <path d="M7.65 10.35L3.35 14.65" />
    </BaseIcon>
  )
}

export function ActivityRingIcon({ className = '', size = 14 }: { className?: string; size?: number }) {
  const renderedSize = scaledIconSize(size)
  return (
    <svg
      width={renderedSize}
      height={renderedSize}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`activity-ring ${className}`}
    >
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.6" />
      <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

export function BackgroundTasksIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.25" width="13" height="11.5" rx="2" />
      <path d="M6.3 6.65L9.15 8.8L6.3 10.95V6.65Z" fill="currentColor" stroke="none" />
      <line x1="10.75" y1="7" x2="12.75" y2="7" />
      <line x1="10.75" y1="10.75" x2="12.75" y2="10.75" />
    </BaseIcon>
  )
}

export function BrandMarkIcon({ size = 44 }: { size?: number }) {
  const renderedSize = scaledIconSize(size)
  return (
    <svg
      width={renderedSize}
      height={renderedSize}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <rect x="4.69" y="4.69" width="38.62" height="38.62" rx="8.72" fill="#F7F9FC" />
      <rect
        x="4.78"
        y="4.78"
        width="38.44"
        height="38.44"
        rx="8.62"
        stroke="#DCE3EC"
        strokeWidth="0.19"
      />
      <path
        d="M16.78 17.91L22.59 23.53L16.78 29.16"
        stroke="#111827"
        strokeWidth="2.91"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="25.13" y="27" width="8.25" height="2.72" rx="1.36" fill="#2563EB" />
    </svg>
  )
}

export function ListStatusIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="4.5" cy="6.25" r="1.5" />
      <line x1="8.25" y1="6.25" x2="14.75" y2="6.25" />
      <circle cx="4.5" cy="11.75" r="1.5" />
      <line x1="8.25" y1="11.75" x2="14.75" y2="11.75" />
    </BaseIcon>
  )
}

export function TerminalPromptIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.25" width="13" height="11.5" rx="2" />
      <path d="M5.75 7.25L8 9.25L5.75 11.25" />
      <line x1="9.75" y1="11.25" x2="12.25" y2="11.25" />
    </BaseIcon>
  )
}

export function CommandTraceIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.25" width="13" height="11.5" rx="2" />
      <path d="M5.75 7.25L8 9.25L5.75 11.25" />
      <line x1="9.75" y1="11.25" x2="12.25" y2="11.25" />
    </BaseIcon>
  )
}

export function FolderIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 5.25A1.5 1.5 0 0 1 4 3.75h3.1l1.4 1.5H14a1.5 1.5 0 0 1 1.5 1.5v6.5A1.5 1.5 0 0 1 14 14.75H4a1.5 1.5 0 0 1-1.5-1.5v-8Z" />
    </BaseIcon>
  )
}

export function FileTextIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4.25 2.5h6.25l3.25 3.25v9.75a1.25 1.25 0 0 1-1.25 1.25h-8.25A1.25 1.25 0 0 1 3 15.5V3.75A1.25 1.25 0 0 1 4.25 2.5Z" />
      <path d="M10.25 2.75V6h3.25" />
      <line x1="6" y1="9.25" x2="12" y2="9.25" />
      <line x1="6" y1="12" x2="10.5" y2="12" />
    </BaseIcon>
  )
}

export function DownloadIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M9 3.25V11" />
      <path d="M6 8.25L9 11.25L12 8.25" />
      <path d="M3.75 12.75V14A1.75 1.75 0 0 0 5.5 15.75H12.5A1.75 1.75 0 0 0 14.25 14V12.75" />
    </BaseIcon>
  )
}

export function FileImageIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4.25 2.5h6.25l3.25 3.25v9.75a1.25 1.25 0 0 1-1.25 1.25h-8.25A1.25 1.25 0 0 1 3 15.5V3.75A1.25 1.25 0 0 1 4.25 2.5Z" />
      <path d="M10.25 2.75V6h3.25" />
      <circle cx="6.8" cy="9.55" r="1.05" />
      <path d="M5.25 13.2l2.15-2.2 1.55 1.5 1.25-1.25 2.55 2.2" />
    </BaseIcon>
  )
}

export function FilePdfIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4.25 2.5h6.25l3.25 3.25v9.75a1.25 1.25 0 0 1-1.25 1.25h-8.25A1.25 1.25 0 0 1 3 15.5V3.75A1.25 1.25 0 0 1 4.25 2.5Z" />
      <path d="M10.25 2.75V6h3.25" />
      <path d="M5.35 12.25V8.8h1.05a1.05 1.05 0 0 1 0 2.1H5.35" />
      <path d="M8.55 8.8h1.1a1.45 1.45 0 0 1 0 2.9h-1.1Z" />
      <path d="M11.95 8.8v2.9M11.95 8.8h1.25M11.95 10.15h.95" />
    </BaseIcon>
  )
}

export function SaveIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.25 4.5A1.25 1.25 0 0 1 4.5 3.25h8.1l2.15 2.15v8.1a1.25 1.25 0 0 1-1.25 1.25h-9A1.25 1.25 0 0 1 3.25 13.5v-9Z" />
      <path d="M5.75 3.5v3.25h5.25V3.5" />
      <path d="M6 14.5v-4h6v4" />
    </BaseIcon>
  )
}

export function AlertCircleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="6.25" />
      <line x1="9" y1="5.5" x2="9" y2="9.75" />
      <circle cx="9" cy="12.35" r="0.75" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.75 5.25h10.5M7 3.25h4M5.25 5.25l.6 8.5a1.25 1.25 0 0 0 1.25 1.15h3.8a1.25 1.25 0 0 0 1.25-1.15l.6-8.5" />
    </BaseIcon>
  )
}

export function PolicyOctagonIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6.4 2.75h5.2l3.65 3.65v5.2l-3.65 3.65H6.4l-3.65-3.65V6.4L6.4 2.75Z" />
      <line x1="9" y1="6.1" x2="9" y2="9.6" />
      <circle cx="9" cy="12" r="0.65" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function ModelChipIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="5" y="5" width="8" height="8" rx="1.6" />
      <path d="M7.25 2.75V5M10.75 2.75V5M7.25 13V15.25M10.75 13V15.25M2.75 7.25H5M2.75 10.75H5M13 7.25H15.25M13 10.75H15.25" />
    </BaseIcon>
  )
}

export function CpuIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="4.25" y="4.25" width="9.5" height="9.5" rx="1.75" />
      <rect x="7" y="7" width="4" height="4" rx="0.75" />
      <path d="M6.5 2.5V4.25M9 2.5V4.25M11.5 2.5V4.25M6.5 13.75V15.5M9 13.75V15.5M11.5 13.75V15.5M2.5 6.5H4.25M2.5 9H4.25M2.5 11.5H4.25M13.75 6.5H15.5M13.75 9H15.5M13.75 11.5H15.5" />
    </BaseIcon>
  )
}

export function MemoryIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="5" width="13" height="8" rx="1.6" />
      <path d="M5.25 7.5H7M8.25 7.5H9.75M11 7.5H12.75M5.25 10.25H12.75M5 13V15M8 13V15M11 13V15M14 13V15" />
    </BaseIcon>
  )
}

export function DiskIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="5" width="13" height="8" rx="2" />
      <path d="M2.75 10.75H15.25" />
      <circle cx="12.5" cy="11.15" r="0.55" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function PaperclipIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12.75 6.25L7.1 11.9a2.1 2.1 0 0 1-2.97-2.97l6.2-6.2a3.35 3.35 0 0 1 4.74 4.74l-6.35 6.35a4.6 4.6 0 0 1-6.5-6.5L8 1.55" />
    </BaseIcon>
  )
}

export function TargetGoalIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="6" />
      <circle cx="9" cy="9" r="3" />
      <circle cx="9" cy="9" r="0.8" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function LightbulbPlanIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6.5 12.25c0-1.2-2-2.2-2-4.5a4.5 4.5 0 1 1 9 0c0 2.3-2 3.3-2 4.5" />
      <line x1="6.75" y1="14.25" x2="11.25" y2="14.25" />
      <line x1="7.5" y1="16" x2="10.5" y2="16" />
    </BaseIcon>
  )
}

export function FolderOpenIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.75 13.75V5.25A1.5 1.5 0 0 1 4.25 3.75h3.1l1.4 1.5h4.75a1.5 1.5 0 0 1 1.5 1.5v1" />
      <path d="M2.75 13.75L4.4 8.5a1.25 1.25 0 0 1 1.2-.85h9.65a.75.75 0 0 1 .72.96l-1.35 4.5a1.25 1.25 0 0 1-1.2.89H3.75a1 1 0 0 1-1-1.25Z" />
    </BaseIcon>
  )
}

export function MoreHorizontalIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="4.5" cy="9" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="9" cy="9" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="13.5" cy="9" r="1.1" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function EditPencilIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12.2 3.3a1.4 1.4 0 0 1 2 2L6.4 13.1l-3 .75.75-3 8.05-7.55Z" />
      <path d="M10.5 5l2 2" />
    </BaseIcon>
  )
}

export function FolderPlusIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M9.5 14.25H4.25A1.5 1.5 0 0 1 2.75 12.75V5.25A1.5 1.5 0 0 1 4.25 3.75h3.1l1.4 1.5h5a1.5 1.5 0 0 1 1.5 1.5v2.25" />
      <path d="M13 10.75v4.5M10.75 13h4.5" />
    </BaseIcon>
  )
}

export function GlobeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="9" r="6" />
      <path d="M3 9h12" />
      <path d="M9 3a9 9 0 0 1 2.5 6A9 9 0 0 1 9 15a9 9 0 0 1-2.5-6A9 9 0 0 1 9 3Z" />
    </BaseIcon>
  )
}

export function VirtualCursorIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4.25 2.75L4.5 12.8L7.2 10.25L9.2 14.8L11.05 13.95L9.05 9.45H13.25L4.25 2.75Z" />
    </BaseIcon>
  )
}

export function RefreshIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M14.5 9a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M14.5 3.5v2.75h-2.75" />
    </BaseIcon>
  )
}

export function ExternalLinkIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M10.5 3.5h4v4" />
      <path d="M8.5 9.5l6-6" />
      <path d="M13.5 10.5v2.75a1.25 1.25 0 0 1-1.25 1.25H4.75a1.25 1.25 0 0 1-1.25-1.25V5.75A1.25 1.25 0 0 1 4.75 4.5H7.5" />
    </BaseIcon>
  )
}

export function ArchiveIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.25" width="13" height="3.5" rx="1.25" />
      <path d="M3.75 6.75v6a2 2 0 0 0 2 2h6.5a2 2 0 0 0 2-2v-6" />
      <line x1="7.4" y1="10.25" x2="10.6" y2="10.25" />
    </BaseIcon>
  )
}

export function ArchiveRestoreIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.25" width="13" height="3.5" rx="1.25" />
      <path d="M3.75 6.75v6a2 2 0 0 0 2 2h1.25" />
      <path d="M14.25 6.75v6a2 2 0 0 1-2 2H11" />
      <path d="M9 14.75V9.25M6.85 11.35L9 9.25l2.15 2.1" />
    </BaseIcon>
  )
}

export function EyeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.25 9s2.6-4.25 6.75-4.25S15.75 9 15.75 9s-2.6 4.25-6.75 4.25S2.25 9 2.25 9Z" />
      <circle cx="9" cy="9" r="2" />
    </BaseIcon>
  )
}

export function KeyIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="6" cy="9" r="2.75" />
      <path d="M8.75 9h6.5M12.5 9v2.25M14.25 9v1.6" />
    </BaseIcon>
  )
}

export function FolderMoveIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.75 5.25A1.5 1.5 0 0 1 4.25 3.75h3l1.35 1.5h5.15a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13.75 14.25h-9.5a1.5 1.5 0 0 1-1.5-1.5v-7.5Z" />
      <path d="M7 9.75h4.25M9.5 8l1.75 1.75L9.5 11.5" />
    </BaseIcon>
  )
}

export function BranchForkIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 9h5.25l4.75-4.25M10.5 4.75h3v3" />
      <path d="M8.75 9l4.75 4.25M10.5 13.25h3v-3" />
    </BaseIcon>
  )
}

export function SubAgentGlyph({ variant = 0, size = 14 }: { variant?: number; size?: number }) {
  const palette = ['#7C6AE6', '#2B9FD9', '#38A169', '#D69E2E', '#805AD5']
  const color = palette[Math.abs(variant) % palette.length]
  const shape = Math.abs(variant) % 3
  const renderedSize = scaledIconSize(size)

  return (
    <svg width={renderedSize} height={renderedSize} viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0">
      {shape === 0 && (
        <path
          d="M5.5 2.5V13.5M10.5 2.5V13.5M2.5 5.5H13.5M2.5 10.5H13.5"
          stroke={color}
          strokeWidth="1.65"
          strokeLinecap="round"
        />
      )}
      {shape === 1 && (
        <>
          <circle cx="8" cy="4.2" r="2.2" fill={color} fillOpacity="0.82" />
          <circle cx="11.8" cy="8" r="2.2" fill={color} fillOpacity="0.65" />
          <circle cx="8" cy="11.8" r="2.2" fill={color} fillOpacity="0.82" />
          <circle cx="4.2" cy="8" r="2.2" fill={color} fillOpacity="0.65" />
        </>
      )}
      {shape === 2 && (
        <>
          <rect x="3" y="3" width="4.2" height="4.2" rx="1.1" fill={color} fillOpacity="0.82" />
          <rect x="8.8" y="3" width="4.2" height="4.2" rx="1.1" fill={color} fillOpacity="0.58" />
          <rect x="3" y="8.8" width="4.2" height="4.2" rx="1.1" fill={color} fillOpacity="0.58" />
          <rect x="8.8" y="8.8" width="4.2" height="4.2" rx="1.1" fill={color} fillOpacity="0.82" />
        </>
      )}
    </svg>
  )
}
