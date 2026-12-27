import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useState } from 'react'
import { createFolderRecord, createHostRecord } from '@shared/records'
import '@renderer/styles/app.css'
import { Button } from '@renderer/components/Button'
import { Modal } from '@renderer/components/Modal'
import { HostPickerModal } from '@renderer/components/HostPickerModal'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { Select } from '@renderer/components/Select'

const calls: string[] = []
function Scenario() {
  const [open, setOpen] = useState(false)
  const [child, setChild] = useState(false)
  const [locked, setLocked] = useState(false)
  return (
    <>
      <button id="launch" onClick={() => setOpen(true)}>Launch</button>
      <Modal
        open={open}
        onClose={() => { calls.push('outer'); setOpen(false) }}
        dismissible={!locked}
        ariaLabel="Outer"
      >
        <button disabled>Unavailable</button>
        <button id="first" onClick={() => setLocked(!locked)}>Toggle</button>
        <Select value="one" options={[{ label: 'One', value: 'one' }]} onChange={() => {}} />
        <button id="last" onClick={() => setChild(true)}>Child</button>
        <button hidden>Hidden</button>
      </Modal>
      <ConfirmDialog
        open={child}
        title="Child"
        description="Confirm"
        confirmLabel="OK"
        onCancel={() => { calls.push('child'); setChild(false) }}
        onConfirm={() => setChild(false)}
      />
    </>
  )
}

const root = createRoot(document.getElementById('root')!)
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => flushSync(() => {
  get(selector).focus()
  get(selector).click()
})
const key = (key: string, shiftKey = false, isComposing = false) => flushSync(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key, shiftKey, isComposing, bubbles: true, cancelable: true
  }))
})
const backdrop = () => flushSync(() => {
  get('.lightweight-dialog-overlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
})
const assert = (ok: boolean, message: string) => { if (!ok) throw Error(message) }

try {
  flushSync(() => root.render(<Scenario />))
  click('#launch')
  assert(document.activeElement === get('#first'), 'initial focus ignored disabled control')
  click('#first')
  backdrop()
  key('Escape')
  assert(!calls.length, 'locked dialog dismissed')
  click('#first')
  key('Tab', true)
  assert(document.activeElement === get('#last'), 'backward tab escaped')
  key('Tab')
  assert(document.activeElement === get('#first'), 'forward tab escaped')
  click('[role=combobox]')
  key('Escape')
  assert(!get('[role=listbox]') && !calls.length, 'Escape closed outer before select')
  click('#last')
  const top = document.querySelectorAll('[role=dialog]')[1]!
  assert(top.contains(document.activeElement), 'focus did not enter child')
  assert(document.getElementById(top.getAttribute('aria-labelledby')!)?.textContent === 'Child', 'missing label')
  backdrop()
  key('Escape', false, true)
  assert(!calls.length, 'parent backdrop or IME dismissed a dialog')
  key('Escape')
  assert(calls.join() === 'child', 'Escape closed both dialogs')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert(document.activeElement === get('#last'), 'child focus restoration')
  key('Escape')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert(document.activeElement === get('#launch'), 'outer focus restoration')
  let submissions = 0
  flushSync(() => root.render(
    <Modal
      open
      as="form"
      closeOnBackdropClick={false}
      title="Form"
      onClose={() => calls.push('form')}
      onSubmit={event => { event.preventDefault(); submissions++ }}
    >
      <input id="field" autoFocus />
      <Button id="ordinary">Action</Button>
      <Button id="submit" type="submit">Submit</Button>
    </Modal>
  ))
  assert(document.activeElement === get('#field'), 'autofocus overwritten')
  backdrop()
  assert(!calls.includes('form'), 'closeOnBackdropClick=false ignored')
  click('#ordinary')
  assert(submissions === 0, 'ordinary button submitted a form')
  click('#submit')
  assert(submissions === 1, 'submit button ignored')

  flushSync(() => root.render(
    <>
      {['First', 'Second'].map(title => (
        <ConfirmDialog
          key={title} open title={title} description={title + ' description'}
          confirmLabel="OK" onCancel={() => calls.push(title)} onConfirm={() => {}}
        />
      ))}
    </>
  ))
  const dialogs = [...document.querySelectorAll('[role=dialog]')]
  assert(dialogs.length === 2, 'missing simultaneous dialogs')
  for (const [i, dialog] of dialogs.entries()) {
    const name = i ? 'Second' : 'First'
    const title = document.getElementById(dialog.getAttribute('aria-labelledby')!)
    const description = document.getElementById(dialog.getAttribute('aria-describedby')!)
    assert(title?.textContent === name && dialog.contains(title), 'duplicate title IDs')
    assert(description?.textContent === name + ' description', 'duplicate description IDs')
  }
  assert(dialogs[1]!.contains(document.activeElement), 'focus did not enter topmost dialog')
  key('Escape')
  assert(calls.at(-1) === 'Second' && !calls.includes('First'), 'wrong layer dismissed')

  const host = createHostRecord('a', {
    alias: 'A', username: 'u', hostname: 'h', port: 22, folderId: 'a', authMethod: 'password'
  })
  const folders = [
    createFolderRecord('a', { name: 'A', parentId: 'b' }),
    createFolderRecord('b', { name: 'B', parentId: 'a' })
  ]
  const hosts = [host, { ...host, id: 'b', alias: 'B', folderId: 'b' }]
  flushSync(() => root.render(
    <HostPickerModal
      open hosts={hosts} folders={folders} initialSelectedHostIds={[]}
      onClose={() => {}} onConfirm={() => {}}
    />
  ))
  assert(document.activeElement === get('input[type=search]'), 'picker did not focus search')
  click('aside button[title="B"]')
  click('input[type=checkbox]')
  assert(document.querySelectorAll('input:checked').length === 3, 'folder batch selection failed')
  click('input[type=checkbox]')
  assert(!document.querySelector('input:checked'), 'batch unselect failed')

  flushSync(() => root.render(
    <HostPickerModal
      key="single" open hosts={hosts} folders={folders} initialSelectedHostIds={['a']}
      selectionMode="single" onClose={() => {}} onConfirm={() => {}}
    />
  ))
  const radios = document.querySelectorAll<HTMLInputElement>('input[type=radio]')
  flushSync(() => radios[1]!.click())
  assert(!radios[0]!.checked && radios[1]!.checked, 'single mode kept multiple hosts')

  flushSync(() => root.render(
    <Modal open bare ariaLabel="Image" onClose={() => calls.push('image')}>
      <span>Image</span>
    </Modal>
  ))
  assert(document.activeElement === get('[role=dialog]'), 'empty dialog did not retain focus')
  key('Tab')
  assert(document.activeElement === get('[role=dialog]'), 'tab escaped empty dialog')
  backdrop()
  assert(calls.at(-1) === 'image', 'active backdrop did not dismiss')
  document.documentElement.dataset.uiTest = 'passed'
} catch (error) {
  document.documentElement.dataset.uiTest = String(error)
}
