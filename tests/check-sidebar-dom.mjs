import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('sidebar-scenarios.jsx', { widths: [410, 1024], previews: ['sidebar'] })
console.log('Sidebar sections, menus and move confirmations passed.')
