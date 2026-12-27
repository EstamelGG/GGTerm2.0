import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('export-scenarios.tsx', {
  widths: [410, 1024],
  previews: ['export-share', 'export-diagnostic']
})
console.log('Conversation export dialog checks passed.')
