export const DEFAULT_MAC_WEBAUTHN_TEAM_ID = 'TEAMID0000'
export const DEFAULT_MAC_WEBAUTHN_BUNDLE_ID = 'com.estamelgg.ggterm2'

export function resolveMacWebAuthnKeychainGroup(
  teamId?: string,
  bundleId?: string
): string {
  const normalizedTeamId = teamId?.trim() || DEFAULT_MAC_WEBAUTHN_TEAM_ID
  const normalizedBundleId = bundleId?.trim() || DEFAULT_MAC_WEBAUTHN_BUNDLE_ID
  return `${normalizedTeamId}.${normalizedBundleId}.webauthn`
}

export function formatWebAuthnAccountLabel(account: {
  credentialId: string
  displayName?: string
  name?: string
}): string {
  const displayName = account.displayName?.trim()
  const name = account.name?.trim()
  if (displayName && name && displayName !== name) {
    return `${displayName} (${name})`
  }
  return displayName || name || account.credentialId
}
