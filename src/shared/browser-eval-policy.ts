const MUTATION_PATTERNS: readonly RegExp[] = [
  /\b(?:fetch|sendBeacon)\s*\(/,
  /\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker|Function|Image|Audio|Request)\b/,
  /\b(?:localStorage|sessionStorage|indexedDB|cookieStore)\b/,
  /\bdocument\.cookie\b/,
  /\b(?:window|document|location|globalThis)\.(?:open|close|write|writeln|assign|replace|reload|execCommand|postMessage)\s*\(/,
  /\b(?:window|document|globalThis)\.(?:location|on[a-z]+)\s*=/,
  /\b(?:alert|confirm|prompt|eval)\s*\(/,
  /\bFunction\s*\(/,
  /(?:\?\.|\.)\s*(?:click|submit|requestSubmit|reset|remove|replaceWith|replaceChildren|append|prepend|appendChild|insertBefore|insertAdjacentHTML|insertAdjacentElement|setAttribute|removeAttribute|toggleAttribute|dispatchEvent|focus|blur|scrollIntoView|showModal|showPopover|hidePopover|close|insertRow|deleteRow|insertCell|deleteCell|select|setRangeText|setSelectionRange|write|writeln|execCommand|removeItem|setItem|clear)\s*(?:\?\.)?\s*\(/,
  /(?:\?\.|\.)\s*(?:innerHTML|outerHTML|textContent|innerText|value|checked|selected|disabled|hidden|href|src|action|method|target|style|className)\s*(?:[+\-*/]?=)(?!=)/,
  /(?:\?\.|\.)\s*(?:dataset|classList)\.\w+\s*(?:[+\-*/]?=)(?!=)/,
  /\[[^\]]+\]\s*(?:[+\-*/]?=)(?!=)/,
  /\bdelete\s+/,
  /\b(?:Object|Reflect)\.(?:assign|defineProperty|setPrototypeOf|deleteProperty)\s*\(/,
  /\bhistory\.(?:pushState|replaceState|back|forward|go)\s*\(/,
  /\bnavigator\.clipboard\.(?:write|writeText)\s*\(/
]

export function isMutatingBrowserEvalExpression(expression: string): boolean {
  return MUTATION_PATTERNS.some((pattern) => pattern.test(expression))
}
