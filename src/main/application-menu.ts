import { Menu, shell, type MenuItemConstructorOptions } from 'electron'
import type { AppMenuAction } from '@shared/ipc'

const PROJECT_URL = 'https://github.com/EstamelGG/GGTerm2.0'

export function installMacApplicationMenu(
  sendAction: (action: AppMenuAction) => void
): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'GGTerm2',
      submenu: [
        { label: '关于 GGTerm2', click: () => sendAction('about') },
        { type: 'separator' },
        {
          label: '设置…',
          accelerator: 'CommandOrControl+,',
          click: () => sendAction('open-settings')
        },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 GGTerm2' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 GGTerm2' }
      ]
    },
    {
      label: '文件',
      submenu: [
        {
          label: '新建聊天',
          accelerator: 'CommandOrControl+N',
          click: () => sendAction('new-chat')
        },
        {
          label: '新建项目',
          accelerator: 'CommandOrControl+Shift+N',
          click: () => sendAction('new-project')
        }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        {
          label: '切换左侧边栏',
          accelerator: 'CommandOrControl+B',
          click: () => sendAction('toggle-sidebar')
        },
        {
          label: '切换右侧面板',
          click: () => sendAction('toggle-drawer')
        },
        { type: 'separator' },
        {
          label: '切换浅色/深色模式',
          click: () => sendAction('toggle-theme')
        }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        {
          label: '切换全屏',
          accelerator: 'Control+Command+F',
          click: (_item, window) => {
            if (window) window.setFullScreen(!window.isFullScreen())
          }
        },
        { type: 'separator' },
        { role: 'front', label: '全部置于前面' },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: 'GGTerm2 项目主页',
          click: () => void shell.openExternal(PROJECT_URL)
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
