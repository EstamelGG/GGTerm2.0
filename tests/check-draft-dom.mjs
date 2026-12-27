import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('draft-scenarios.jsx')
console.log('Draft session creation, navigation and retry checks passed.')
