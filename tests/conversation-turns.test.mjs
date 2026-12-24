import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createModuleLoader } from './load-modules.mjs'

const loader = await createModuleLoader()
after(() => loader.close())

const { buildTurnPreview } = await loader.load('/src/renderer/src/utils/conversation-turns.ts')

function textMessage(role, text) {
  return {
    id: `${role}-1`,
    role,
    parts: [{ type: 'text', text }]
  }
}

test('separates the first-line question from the secondary answer preview', () => {
  const preview = buildTurnPreview([
    textMessage('user', '\n这个表是做什么的\n再补充一下背景'),
    textMessage('assistant', '问的是 `history_uint`。\n\n我先查看表结构和样例。')
  ])

  assert.deepEqual(preview, {
    question: '这个表是做什么的…',
    answer: '问的是 `history_uint`。\n\n我先查看表结构和样例。'
  })
})

test('keeps a single-line question intact for CSS ellipsis handling', () => {
  const question = '请详细解释这个非常长的单行问题'.repeat(4)
  const preview = buildTurnPreview([
    textMessage('user', question),
    textMessage('assistant', '这是回答')
  ])

  assert.deepEqual(preview, {
    question,
    answer: '这是回答'
  })
})
