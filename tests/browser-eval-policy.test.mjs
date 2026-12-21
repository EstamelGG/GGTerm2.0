import assert from 'node:assert/strict'
import test from 'node:test'
import { isMutatingBrowserEvalExpression } from '../src/shared/browser-eval-policy.ts'

test('read-only browser_eval expressions using common data helpers stay readonly', () => {
  const readOnlyExpressions = [
    `Array.from(document.querySelectorAll('tr')).map((row) => row.innerText.replace(/\\s+/g, ' ').trim())`,
    `(() => { const open = document.querySelector('[aria-expanded="true"]'); return { open: Boolean(open), text: document.body.innerText.slice(0, 500) }; })()`,
    `({ value: document.querySelector('input')?.value, href: location.href, title: document.title })`,
    `Array.from(document.querySelectorAll('button')).filter((el) => !el.disabled).map((el) => el.getAttribute('aria-label'))`,
    `await new Promise((resolve) => setTimeout(resolve, 100))`
  ]
  for (const expression of readOnlyExpressions) {
    assert.equal(isMutatingBrowserEvalExpression(expression), false, expression)
  }
})

test('browser_eval expressions that mutate state or trigger side effects require approval', () => {
  const mutatingExpressions = [
    `document.querySelector('button').click()`,
    `document.querySelector('input').value = 'ops'`,
    `document.querySelector('form').submit()`,
    `document.querySelector('div').innerHTML = '<span>ok</span>'`,
    `document.querySelector('div').setAttribute('data-ready', '1')`,
    `fetch('/ui/api/power', { method: 'POST' })`,
    `window.open('https://example.com')`,
    `location.replace('https://example.com')`,
    `localStorage.setItem('token', 'x')`,
    `document.cookie = 'session=1'`,
    `history.pushState({}, '', '/next')`,
    `delete window.__ggtermVirtualCursor`,
    `Reflect.deleteProperty(document.body.dataset, 'ready')`,
    `document.querySelector('button')?.click?.()`,
    `const key = 'x'; window[key] = 1`
  ]
  for (const expression of mutatingExpressions) {
    assert.equal(isMutatingBrowserEvalExpression(expression), true, expression)
  }
})
