// Sandboxed preloads cannot require shared JS chunks from other preload entries.
export const BROWSER_DIALOG_CHANNEL = 'ggterm:browser-dialog'
export type BrowserDialogKind = 'alert' | 'confirm' | 'print'
