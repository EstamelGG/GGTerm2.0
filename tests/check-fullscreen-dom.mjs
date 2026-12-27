import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('fullscreen-scenarios.tsx', {
  widths: [560, 1024],
  previews: ['chart', 'topology']
})
console.log('Chart and topology fullscreen interaction checks passed.')
