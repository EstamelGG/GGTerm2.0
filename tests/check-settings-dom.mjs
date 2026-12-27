import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('settings-scenarios.jsx', {
  widths: [410, 1080],
  previews: ['appearance', 'extensions', 'browser-passwords', 'general']
})
console.log('Settings layout and interaction checks passed.')
