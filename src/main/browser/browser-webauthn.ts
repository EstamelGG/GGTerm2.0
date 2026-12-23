import { execFileSync } from 'node:child_process'
import { BrowserWindow, app, dialog, type Session } from 'electron'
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

function macAppHasBrowserPasskeyEntitlement(): boolean {
  const override = process.env.GGTERM_MAC_PLATFORM_PASSKEYS
  if (override === '1') return true
  if (override === '0') return false
  if (cachedBrowserPasskeyEntitlement !== null) return cachedBrowserPasskeyEntitlement
  try {
    const entitlements = execFileSync(
      '/usr/bin/codesign',
      ['-d', '--entitlements', ':-', app.getPath('exe')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
    cachedBrowserPasskeyEntitlement = entitlements.includes(
      'com.apple.developer.web-browser.public-key-credential'
    )
  } catch {
    cachedBrowserPasskeyEntitlement = false
  }
  return cachedBrowserPasskeyEntitlement
}

async function chooseWebAuthnAccount(
  details: WebAuthnAccountDetails
): Promise<string | null> {
  const accounts = details.accounts.filter(
    (account) => typeof account.credentialId === 'string' && account.credentialId.length > 0
  )
  if (accounts.length === 0) return null
  if (accounts.length === 1) return accounts[0]!.credentialId

  const parentWindow =
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ??
    null
  const options = {
    type: 'question' as const,
    title: '选择通行密钥',
    message: `选择用于 ${details.relyingPartyId} 的通行密钥`,
    detail: '检测到多个可用账号，请选择本次验证使用的账号。',
    buttons: [...accounts.map(formatWebAuthnAccountLabel), '取消'],
    defaultId: 0,
    cancelId: accounts.length,
    noLink: true
  }
  const result = parentWindow
    ? await dialog.showMessageBox(parentWindow, options)
    : await dialog.showMessageBox(options)
  return accounts[result.response]?.credentialId ?? null
}

export function configureBrowserWebAuthn(browserSession: Session): void {
  if (process.platform !== 'darwin') return

  const platformPasskeys = macAppHasBrowserPasskeyEntitlement()
  const keychainAccessGroup = resolveMacWebAuthnKeychainGroup(
    process.env.GGTERM_MAC_TEAM_ID,
    process.env.GGTERM_BUNDLE_ID
  )

  try {
    app.configureWebAuthn({
      touchID: {
        keychainAccessGroup,
        promptReason: 'verify your identity for $1'
      },
      platformPasskeys
    })
  } catch (error) {
    console.warn('[webauthn] Failed to configure macOS platform authenticator:', error)
  }

  browserSession.on('select-webauthn-account', (_event, details, callback) => {
    void chooseWebAuthnAccount(details).then(
      (credentialId) => callback(credentialId),
      () => callback(null)
    )
  })

  if (platformPasskeys) {
    browserSession.on('select-webauthn-authenticator', (event, callback) => {
      callback(
        event.authenticators.includes('platformPasskeys')
          ? 'platformPasskeys'
          : (event.authenticators[0] ?? null)
      )
    })
  }
}
