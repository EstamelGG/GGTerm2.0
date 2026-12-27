import { dialog, type BrowserWindow, type WebContents } from 'electron'
import { BROWSER_DIALOG_CHANNEL } from '@shared/browser-dialog'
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
  interactiveWindow: (source: WebContents) => BrowserWindow | null
): void {
  host.on('will-attach-webview', (_event, prefs) => {
    prefs.preload = preload
    prefs.disableDialogs = true
  })

  function bindPage(source: WebContents) {
    source.setWindowOpenHandler(({ url }) => {
      const parent = interactiveWindow(source)
      if (!parent || !isAllowedBrowserPopupUrl(url)) return { action: 'deny' }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent,
          show: false,
          width: 540,
          height: 760,
          minWidth: 360,
          minHeight: 420,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: {
            contextIsolation: true,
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
      if (!interactiveWindow(source)) {
        popup.destroy()
        return
      }
      bindPage(popup.webContents)
      popup.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedBrowserPopupUrl(url)) event.preventDefault()
      })
      popup.show()
    })

    source.ipc.on(BROWSER_DIALOG_CHANNEL, (event, kind, message) => {
      const parent = interactiveWindow(source)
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
