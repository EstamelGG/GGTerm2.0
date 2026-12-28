/// <reference lib="dom" />

import { contextBridge, ipcRenderer } from 'electron'
import {
  BROWSER_DIALOG_CHANNEL,
  BROWSER_POPUP_ARGUMENT,
  BROWSER_POPUP_CLOSE_CHANNEL,
  type BrowserDialogKind
} from '@shared/browser-dialog'

// Native dialogs are disabled for guests. Only the host can present one.
// The page expects an immediate answer to confirm(), so only this guest waits.
contextBridge.executeInMainWorld({
  func: (request: (kind: BrowserDialogKind, message: string) => boolean) => {
    window.alert = (value = '') => { request('alert', String(value)) }
    window.confirm = (value = '') => request('confirm', String(value))
    window.print = () => { request('print', '') }
  },
  args: [(kind: BrowserDialogKind, message: string) => ipcRenderer.sendSync(BROWSER_DIALOG_CHANNEL, kind, message)]
})

// Chromium runs beforeunload before Electron sees a script-initiated close.
// Route only a popup's own close through the same path as the window button.
if (process.isMainFrame && process.argv.includes(BROWSER_POPUP_ARGUMENT)) {
  contextBridge.executeInMainWorld({
    func: (closePopup: () => void) => { window.close = () => closePopup() },
    args: [() => ipcRenderer.send(BROWSER_POPUP_CLOSE_CHANNEL)]
  })
}
