import { Menu, shell, type MenuItemConstructorOptions } from 'electron'
import type { AppMenuAction } from '@shared/ipc'
import { translate } from '@shared/i18n'

const PROJECT_URL = 'https://github.com/EstamelGG/GGTerm2.0'

export function installMacApplicationMenu(
  sendAction: (action: AppMenuAction) => void
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'GGTerm2',
      submenu: [
        { label: translate('关于 GGTerm2'), click: () => sendAction('about') },
        { label: translate('检查更新…'), click: () => sendAction('check-updates') },
        { type: 'separator' },
        {
          label: translate('设置…'),
          accelerator: 'CommandOrControl+,',
          click: () => sendAction('open-settings')
        },
        { type: 'separator' },
        { role: 'services', label: translate('服务') },
        { type: 'separator' },
        { role: 'hide', label: translate('隐藏 GGTerm2') },
        { role: 'hideOthers', label: translate('隐藏其他') },
        { role: 'unhide', label: translate('全部显示') },
        { type: 'separator' },
        { role: 'quit', label: translate('退出 GGTerm2') }
      ]
    },
    {
      label: translate('文件'),
      submenu: [
        {
          label: translate('新建聊天'),
          accelerator: 'CommandOrControl+N',
          click: () => sendAction('new-chat')
        },
        {
          label: translate('新建项目'),
          accelerator: 'CommandOrControl+Shift+N',
          click: () => sendAction('new-project')
        }
      ]
    },
    {
      label: translate('编辑'),
      submenu: [
        { role: 'undo', label: translate('撤销') },
        { role: 'redo', label: translate('重做') },
        { type: 'separator' },
        { role: 'cut', label: translate('剪切') },
        { role: 'copy', label: translate('复制') },
        { role: 'paste', label: translate('粘贴') },
        { role: 'selectAll', label: translate('全选') }
      ]
    },
    {
      label: translate('视图'),
      submenu: [
        {
          label: translate('切换左侧边栏'),
          accelerator: 'CommandOrControl+B',
          click: () => sendAction('toggle-sidebar')
        },
        {
          label: translate('切换右侧面板'),
          click: () => sendAction('toggle-drawer')
        },
        { type: 'separator' },
        {
          label: translate('切换浅色/深色模式'),
          click: () => sendAction('toggle-theme')
        }
      ]
    },
    {
      label: translate('窗口'),
      submenu: [
        { role: 'minimize', label: translate('最小化') },
        { role: 'zoom', label: translate('缩放') },
        {
          label: translate('切换全屏'),
          accelerator: 'Control+Command+F',
          click: (_item, window) => {
            if (window) window.setFullScreen(!window.isFullScreen())
          }
        },
        { type: 'separator' },
        { role: 'front', label: translate('全部置于前面') },
        { type: 'separator' },
        { role: 'close', label: translate('关闭窗口') }
      ]
    },
    {
      label: translate('帮助'),
      submenu: [
        {
          label: translate('GGTerm2 项目主页'),
          click: () => void shell.openExternal(PROJECT_URL)
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
