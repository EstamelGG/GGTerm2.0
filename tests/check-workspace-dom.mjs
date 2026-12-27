import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('workspace-scenarios.jsx')
console.log('Workspace refresh, navigation and active stream checks passed.')
await checkInChrome('workspace-layout-scenarios.jsx', { widths: [410, 1320] })
console.log('Workspace resizing, shortcuts and focus loss checks passed.')
