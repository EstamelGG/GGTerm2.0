import { translate } from '@shared/i18n'
import { execFileSync } from 'node:child_process'
import {
  app,
  dialog,
  webContents,
  type BrowserWindow,
  type Session,
  type WebContents,
  type WebFrameMain
} from 'electron'
import {
  formatWebAuthnAccountLabel,
  resolveMacWebAuthnKeychainGroup
} from '@shared/webauthn'

interface WebAuthnAccountChoice {
  credentialId: string
  displayName?: string
  name?: string
  userHandle?: string
}

interface WebAuthnAccountDetails {
  relyingPartyId: string
  accounts: WebAuthnAccountChoice[]
}

let cachedBrowserPasskeyEntitlement: boolean | null = null
let cachedEntitlements: string | null | undefined

function readAppEntitlements(): string {
  if (cachedEntitlements !== undefined) return cachedEntitlements ?? ''
  try {
    cachedEntitlements = execFileSync(
      '/usr/bin/codesign',
      ['-d', '--entitlements', ':-', app.getPath('exe')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
  } catch {
    cachedEntitlements = null
  }
  return cachedEntitlements ?? ''
}

function readEntitlementString(entitlements: string, key: string): string | undefined {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = entitlements.match(
    new RegExp(`<key>${escapedKey}<\\/key>\\s*<string>([^<]*)<\\/string>`)
  )
  return match?.[1]?.trim() || undefined
}

function resolveRuntimeMacWebAuthnKeychainGroup(): string | null {
  const entitlements = readAppEntitlements()
  const applicationIdentifier = readEntitlementString(
    entitlements,
    'com.apple.application-identifier'
  )
  const entitlementTeamId =
    readEntitlementString(entitlements, 'com.apple.developer.team-identifier') ??
    (applicationIdentifier?.includes('.')
      ? applicationIdentifier.slice(0, applicationIdentifier.indexOf('.'))
      : applicationIdentifier)
  const entitlementBundleId = applicationIdentifier?.includes('.')
    ? applicationIdentifier.slice(applicationIdentifier.indexOf('.') + 1)
    : undefined
  return resolveMacWebAuthnKeychainGroup(
    process.env.GGTERM_MAC_TEAM_ID?.trim() || entitlementTeamId,
    process.env.GGTERM_BUNDLE_ID?.trim() || entitlementBundleId
  )
}

function macAppHasBrowserPasskeyEntitlement(): boolean {
  const override = process.env.GGTERM_MAC_PLATFORM_PASSKEYS
  if (override === '1') return true
  if (override === '0') return false
  if (cachedBrowserPasskeyEntitlement !== null) return cachedBrowserPasskeyEntitlement
  cachedBrowserPasskeyEntitlement = readAppEntitlements().includes(
    'com.apple.developer.web-browser.public-key-credential'
  )
  return cachedBrowserPasskeyEntitlement
}

async function chooseWebAuthnAccount(
  details: WebAuthnAccountDetails,
  parentWindow: BrowserWindow
): Promise<string | null> {
  const accounts = details.accounts.filter(
    (account) => typeof account.credentialId === 'string' && account.credentialId.length > 0
  )
  if (accounts.length === 0) return null
  if (accounts.length === 1) return accounts[0]!.credentialId

  const options = {
    type: 'question' as const,
    title: translate("选择通行密钥"),
    message: translate("选择用于 {0} 的通行密钥", { 0: details.relyingPartyId }),
    detail: translate("检测到多个可用账号，请选择本次验证使用的账号。"),
    buttons: [...accounts.map(formatWebAuthnAccountLabel), translate("取消")],
    defaultId: 0,
    cancelId: accounts.length,
    noLink: true
  }
  const result = await dialog.showMessageBox(parentWindow, options)
  return accounts[result.response]?.credentialId ?? null
}

export function configureBrowserWebAuthn(
  browserSession: Session,
  interactiveWindow: (contents: WebContents) => BrowserWindow | null
): void {
  if (process.platform !== 'darwin') return

  const platformPasskeys = macAppHasBrowserPasskeyEntitlement()
  const keychainAccessGroup = resolveRuntimeMacWebAuthnKeychainGroup()

  if (keychainAccessGroup || platformPasskeys) {
    try {
      app.configureWebAuthn({
        ...(keychainAccessGroup
          ? {
              touchID: {
                keychainAccessGroup,
                promptReason: 'verify your identity for $1'
              }
            }
          : {}),
        platformPasskeys
      })
    } catch (error) {
      console.warn('[webauthn] Failed to configure macOS platform authenticator:', error)
    }
  }

  const windowForFrame = (frame: WebFrameMain | null) => {
    const contents = frame && webContents.fromFrame(frame)
    return contents && interactiveWindow(contents)
  }
  browserSession.on('select-webauthn-account', (_event, details, callback) => {
    const parent = windowForFrame(details.frame)
    if (!parent) return callback(null)
    void chooseWebAuthnAccount(details, parent).then(
      (credentialId) => callback(credentialId),
      () => callback(null)
    )
  })

  if (platformPasskeys) {
    browserSession.on('select-webauthn-authenticator', (event, callback) => {
      if (!windowForFrame(event.frame)) return callback(null)
      callback(
        event.authenticators.includes('platformPasskeys')
          ? 'platformPasskeys'
          : (event.authenticators[0] ?? null)
      )
    })
  }
}
