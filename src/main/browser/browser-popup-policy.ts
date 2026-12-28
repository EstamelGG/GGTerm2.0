import { dialog, type WebContents } from 'electron'
import type { BrowserController } from './browser-controller'
import {
  BROWSER_DIALOG_CHANNEL,
  BROWSER_POPUP_ARGUMENT,
  BROWSER_POPUP_CLOSE_CHANNEL
} from '@shared/browser-dialog'
import { translate } from '@shared/i18n'

export function isAllowedBrowserPopupUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed === 'about:blank') return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

// Decide before Electron creates native UI. A visible child can activate the
// entire app and restore a minimized parent before any focus event is delivered.
export function installBrowserWindowPolicy(
  host: WebContents,
  preload: string,
  browser: BrowserController
): void {
  host.on('will-attach-webview', (_event, prefs) => {
    prefs.preload = preload
    prefs.disableDialogs = true
  })

  function bindPage(source: WebContents) {
    source.setWindowOpenHandler(({ url }) => {
      const parent = browser.interactiveWindow(source)
      const background = browser.canOpenAgentPopup(source)
      if ((!parent && !background) || !isAllowedBrowserPopupUrl(url)) return { action: 'deny' }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...(parent ? { parent } : {}),
          show: false,
          focusable: !background,
          closable: true,
          frame: true,
          modal: false,
          alwaysOnTop: false,
          fullscreen: false,
          skipTaskbar: background,
          width: 540,
          height: 760,
          minWidth: 360,
          minHeight: 420,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: {
            additionalArguments: [BROWSER_POPUP_ARGUMENT],
            contextIsolation: true,
            webviewTag: false,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            disableDialogs: true,
            focusOnNavigation: false
          }
        }
      }
    })
    source.on('did-create-window', (popup) => {
      const background = browser.canOpenAgentPopup(source)
      if ((!background && !browser.interactiveWindow(source)) || !browser.registerPopup(source, popup)) {
        popup.destroy()
        return
      }
      const contents = popup.webContents
      bindPage(contents)
      const guardNavigation = (event: Electron.Event, url: string) => {
        if (!isAllowedBrowserPopupUrl(url)) event.preventDefault()
      }
      contents.on('will-navigate', guardNavigation)
      contents.on('will-redirect', guardNavigation)

      // Let normal unload handlers notify the opener. A page cannot veto a
      // window close or keep the app alive by hanging during unload.
      let closing: NodeJS.Timeout | undefined
      popup.once('close', () => {
        closing = setTimeout(() => {
          if (!popup.isDestroyed()) popup.destroy()
        }, 1500)
        closing.unref()
      })
      contents.on('will-prevent-unload', event => {
        if (closing) event.preventDefault()
      })
      contents.ipc.on(BROWSER_POPUP_CLOSE_CHANNEL, event => {
        if (!closing && event.senderFrame === contents.mainFrame) popup.close()
      })
      popup.once('closed', () => clearTimeout(closing))
      if (!background) popup.show()
    })

    source.ipc.on(BROWSER_DIALOG_CHANNEL, (event, kind, message) => {
      const parent = browser.interactiveWindow(source)
      if (!parent || event.senderFrame !== source.mainFrame || typeof message !== 'string') {
        event.returnValue = false
        return
      }
      if (kind === 'print') {
        event.returnValue = false
        source.print()
        return
      }
      if (kind !== 'alert' && kind !== 'confirm') {
        event.returnValue = false
        return
      }
      const confirm = kind === 'confirm'
      void dialog.showMessageBox(parent, {
        message: source.mainFrame.origin,
        detail: message,
        buttons: confirm ? [translate('确定'), translate('取消')] : [translate('确定')],
        cancelId: confirm ? 1 : 0,
        noLink: true
      }).then(
        ({ response }) => { event.returnValue = response === 0 },
        () => { event.returnValue = false }
      )
    })
  }

  host.on('did-attach-webview', (_event, guest) => bindPage(guest))
}
