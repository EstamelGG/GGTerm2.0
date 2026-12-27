import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('assets-scenarios.jsx', {
  widths: [410, 1024],
  previews: ['assets', 'audit', 'host', 'jump', 'import', 'export', 'file']
})
console.log('Host assets, audit and file editor checks passed.')
