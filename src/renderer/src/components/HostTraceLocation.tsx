import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { buildFolderPath, getDefaultHostAddress } from '@shared/host-utils'
import { translate } from '@shared/i18n'
import { formatPortForwardEndpoint } from '@shared/port-forward'
import type { HostFolder, HostLocation, HostRecord } from '@shared/types'

const CurrentHostLookup = createContext<((id: string) => (HostLocation & { alias: string }) | undefined) | null>(null)

// Older message parts only stored the host ID. Keep current inventory distinct
// from the connection endpoint recorded by the main process for new actions.
export function HostTraceProvider({ hosts, folders, children }: {
  hosts: readonly HostRecord[]
  folders: readonly HostFolder[]
  children: ReactNode
}) {
  const lookup = useMemo(() => {
    const byId = new Map(hosts.map(host => [host.id, host]))
    const foldersById = new Map(folders.map(folder => [folder.id, folder]))
    return (id: string) => {
      const host = byId.get(id)
      if (!host) return
      const { hostname, port } = getDefaultHostAddress(host)
      return { alias: host.alias, folderPath: buildFolderPath(foldersById, host.folderId, ''), hostname, port }
    }
  }, [hosts, folders])
  return <CurrentHostLookup.Provider value={lookup}>{children}</CurrentHostLookup.Provider>
}

export function HostTraceLocation({ hostLocation, hostAlias, hostId }: {
  hostLocation?: HostLocation
  hostAlias: string
  hostId?: string
}) {
  const lookup = useContext(CurrentHostLookup)
  const current = !hostLocation && hostId ? lookup?.(hostId) : undefined
  const location = hostLocation ?? current
  if (!location?.hostname.trim()) return null
  const address = formatPortForwardEndpoint(location.hostname, location.port)
  const path = [location.folderPath || translate("未分组"), current?.alias ?? hostAlias].join(' / ')
  return (
    <span className="ui-metadata flex min-w-0 flex-wrap items-baseline gap-x-2 text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
      {current && <span>{translate("当前资产")}</span>}
      <bdi className="min-w-0 font-mono tabular-nums" dir="ltr">{address}</bdi>
      <bdi className="min-w-0">{path}</bdi>
    </span>
  )
}
