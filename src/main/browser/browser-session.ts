import path from 'node:path'
import { app, session } from 'electron'
import { BROWSER_SESSION_PARTITION } from '@shared/browser-url'

export function configureBrowserSession(): void {
  const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION)
  browserSession.on('will-download', (_event, item) => {
    const filename = path.basename(item.getFilename()) || 'download'
    item.setSaveDialogOptions({
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), filename)
    })
  })
}
