import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('drawer-scenarios.jsx', {
  widths: [276, 540],
  previews: ['drawer-launcher', 'drawer-files', 'drawer-audit', 'drawer-terminal', 'drawer-menu', 'drawer-forward']
})
console.log('Drawer tabs, resources, audit and terminal checks passed.')
