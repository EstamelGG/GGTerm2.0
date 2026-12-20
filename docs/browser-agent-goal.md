# Browser Agent Goal

## Objective

Make the embedded browser agent operate through a structured page model. DOM and accessibility state are the source of truth for reading and interacting with web pages. Screenshots are reserved for visual verification.

## Target behavior

- Inspect returns page text, URL, title, viewport, interactive elements, roles, names, values, visibility, disabled state, and stable refs.
- Click, type, paste, key presses, scrolling, and waiting resolve targets from the structured page model.
- Re-inspection after navigation, scrolling, or a state-changing action refreshes refs instead of replaying stale coordinates.
- Background operations do not activate or focus the GGTerm window.
- Screenshots require an explicit visual purpose and are never used to read text, links, lists, or controls.
- A browser tab exposes a single target identity based on `tabId`.

## Implementation direction

Use Electron's existing WebContents as the page transport. Keep the browser session and current WebView alive. Build a small Playwright-like adapter for locator resolution, accessibility metadata, actionability checks, and waits. Do not launch a second browser or duplicate tab state.

## Cleanup rules

- Remove coordinate-first and screenshot-first branches after structured actions cover their use cases.
- Remove duplicated target-resolution scripts and legacy compatibility paths.
- Keep the virtual cursor only as user-facing progress feedback.
- Delete tests that only preserve old behavior. Replace them with focused browser adapter tests for locator resolution, actionability, background actions, and stale-ref handling.

## Completion criteria

1. A normal text/list/form task completes without `browser_screenshot`.
2. Visual tasks call `browser_screenshot` only after a structured inspection or action fails to answer a visual question.
3. Browser actions continue while another macOS app is foreground.
4. Typecheck and the full Node test suite pass. Browser integration checks remain in the Electron runtime because they require a live WebContents page.
