import { stripVTControlCharacters } from 'node:util'

const MASK = '[已脱敏]'
const SECRET_PROMPT =
  /(?:password|passphrase|passcode|verification code|one.time (?:password|code)|\b(?:pin|otp|token)\b|api[ _-]?key|密码|口令|验证码|密钥|令牌)/i
const CREDENTIAL =
  /((?:password|passwd|passphrase|passcode|pwd|api[_-]?key|access[_-]?key(?:[_-]?id)?|token|secret(?:[_-]?key)?|private[_-]?key|otp|密码|口令|密钥|验证码|令牌)["']?[ \t]*(?:[:=：]|是|为)[ \t]*|--(?:password|token|api-key|secret|user)[ \t]+|(?:sshpass\s+-p|curl\s+-u|mysql\s+-p|redis-cli\s+-a)\s*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\s,;&'"]+)/gi
const TOKEN =
  /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g

export interface ShellReview {
  command: string
  recentOutput?: string
  input?: string
  goal: string
  reason: string
  summary?: string
  hostAlias: string
}

// Mask before truncation. A value may also occur unlabelled in the goal or reason.
export function prepareShellReview(raw: ShellReview): ShellReview {
  const secrets = new Set<string>()
  const remember = (value: string) => {
    if (value.length >= 3 && value !== MASK) secrets.add(value)
    return MASK
  }
  const maskValue = (_: string, prefix: string, value: string) =>
    prefix + remember(value.replace(/^['"]|['"]$/g, ''))

  function mask(text: string): string {
    return text
      .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi, remember)
      .replace(/(\b[a-z][\w+.-]{0,30}:\/\/[^\s/:@]*:)([^\s@]+)@/gi,
        (_, prefix, value) => prefix + remember(value) + '@')
      .replace(/(\b(?:bearer|basic)[ \t]+)([\w.+/=-]+)/gi, maskValue)
      .replace(/((?:authorization|cookie)["']?[ \t]*[:=][ \t]*["']?)([^"'\r\n]+)/gi, maskValue)
      .replace(/((?:password|passphrase) for [^:\r\n]{1,128}:[ \t]*)([^\r\n]+)/gi, maskValue)
      .replace(CREDENTIAL, maskValue)
      .replace(TOKEN, remember)
      .replace(/^[A-Za-z0-9+/]{60,}={0,2}$/gm, remember)
  }

  const output = stripVTControlCharacters(raw.recentOutput ?? '').replace(/\r\n?/g, '\n')
  const lastLine = output.trimEnd().split('\n').at(-1) ?? ''
  const secretInput = SECRET_PROMPT.test(lastLine) &&
    !/[\[(]\s*(?:y(?:es)?\/n(?:o)?|n(?:o)?\/y(?:es)?)\s*[\])]\s*[:?：？]?$/i.test(lastLine)
  if (raw.input && secretInput) remember(raw.input.trim())
  const review: ShellReview = {
    command: mask(stripVTControlCharacters(raw.command)),
    hostAlias: mask(raw.hostAlias),
    goal: mask(raw.goal),
    reason: mask(raw.reason),
    ...(raw.summary ? { summary: mask(raw.summary) } : {}),
  }
  if (raw.input !== undefined) {
    review.recentOutput = mask(output)
    review.input = secretInput && raw.input.trim() && raw.input !== '\x03' ? MASK : mask(raw.input)
  }
  // Replace longer matches first so masking a prefix cannot reveal the rest of a secret.
  const ordered = [...secrets].sort((a, b) => b.length - a.length)
  for (const key of Object.keys(review) as (keyof ShellReview)[]) {
    let text = review[key]!
    for (const secret of ordered) text = text.replaceAll(secret, MASK)
    review[key] = text
  }
  if (review.recentOutput) review.recentOutput = review.recentOutput.slice(-4096)
  return review
}
