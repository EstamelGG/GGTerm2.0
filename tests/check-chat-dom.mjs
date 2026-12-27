import { checkInChrome } from './ui/chrome.mjs'

await checkInChrome('chat-scenarios.jsx', {
  widths: [320, 880],
  previews: ['chat-home', 'chat-messages', 'chat-queue', 'chat-suggestions', 'chat-terminal']
})
console.log('Chat messages, composer, queue and read-only terminal checks passed.')
