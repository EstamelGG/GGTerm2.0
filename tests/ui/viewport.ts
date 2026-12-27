// Chrome enforces a minimum top-level window width. A same-origin frame
// gives narrow dialogs, portals and media queries the exact requested width.
export const viewportWidth = Number(new URLSearchParams(location.search).get('width'))

export async function inViewport(
  run: () => Promise<void> | number,
  scenario?: () => string
) {
  if (window === window.parent) {
    const frame = document.createElement('iframe')
    frame.width = String(viewportWidth)
    frame.height = '1300'
    frame.src = location.href
    frame.style.cssText = 'position: fixed; inset: 0; border: 0'
    document.body.append(frame)
    return
  }
  const result = window.parent.document.documentElement.dataset
  try {
    if (innerWidth !== viewportWidth) throw Error('Unexpected viewport ' + innerWidth)
    result.uiTest = String((await run()) ?? 'passed')
  } catch (error) {
    result.uiTest = [scenario?.(), String(error)].filter(Boolean).join(' ')
  }
}
