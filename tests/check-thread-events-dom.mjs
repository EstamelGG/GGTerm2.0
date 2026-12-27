import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('thread-events-scenarios.jsx')
console.log('Conversation event subscription checks passed.')
