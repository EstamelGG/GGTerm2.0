import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('typography-scenarios.tsx', { widths: [410, 1024], expected: '48' })
console.log('96 typography scenarios passed.')
