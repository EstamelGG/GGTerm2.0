// Sandboxed preloads cannot require shared JS chunks from other preload entries.
export const BROWSER_DIALOG_CHANNEL = 'ggterm:browser-dialog'
export type BrowserDialogKind = 'alert' | 'confirm' | 'print'
export const BROWSER_POPUP_ARGUMENT = '--ggterm-browser-popup'
export const BROWSER_POPUP_CLOSE_CHANNEL = 'ggterm:browser-popup-close'
