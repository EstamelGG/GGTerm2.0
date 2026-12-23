import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import type { TokenStyles } from 'shiki/types'
import apache from 'shiki/langs/apache.mjs'
import bash from 'shiki/langs/bash.mjs'
import c from 'shiki/langs/c.mjs'
import cpp from 'shiki/langs/cpp.mjs'
import csharp from 'shiki/langs/csharp.mjs'
import css from 'shiki/langs/css.mjs'
import diff from 'shiki/langs/diff.mjs'
import dockerfile from 'shiki/langs/dockerfile.mjs'
import dotenv from 'shiki/langs/dotenv.mjs'
import go from 'shiki/langs/go.mjs'
import graphql from 'shiki/langs/graphql.mjs'
import html from 'shiki/langs/html.mjs'
import ini from 'shiki/langs/ini.mjs'
import java from 'shiki/langs/java.mjs'
import javascript from 'shiki/langs/javascript.mjs'
import json from 'shiki/langs/json.mjs'
import jsonc from 'shiki/langs/jsonc.mjs'
import jsx from 'shiki/langs/jsx.mjs'
import log from 'shiki/langs/log.mjs'
import makefile from 'shiki/langs/makefile.mjs'
import markdown from 'shiki/langs/markdown.mjs'
import nginx from 'shiki/langs/nginx.mjs'
import php from 'shiki/langs/php.mjs'
import powershell from 'shiki/langs/powershell.mjs'
import python from 'shiki/langs/python.mjs'
import rust from 'shiki/langs/rust.mjs'
import shellsession from 'shiki/langs/shellsession.mjs'
import sql from 'shiki/langs/sql.mjs'
import sshConfig from 'shiki/langs/ssh-config.mjs'
import systemd from 'shiki/langs/systemd.mjs'
import toml from 'shiki/langs/toml.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import typescript from 'shiki/langs/typescript.mjs'
import xml from 'shiki/langs/xml.mjs'
import yaml from 'shiki/langs/yaml.mjs'
import githubDark from 'shiki/themes/github-dark-default.mjs'
import githubLight from 'shiki/themes/github-light-default.mjs'

export interface HighlightedTokenStyle {
  color?: string
  backgroundColor?: string
  fontStyle?: 'italic'
  fontWeight?: '700'
  textDecorationLine?: string
}

export interface HighlightedToken {
  content: string
  light?: HighlightedTokenStyle
  dark?: HighlightedTokenStyle
}

export type HighlightedLines = HighlightedToken[][]

type SyntaxHighlighter = Awaited<ReturnType<typeof createHighlighterCore>>

const CODE_THEMES = {
  light: 'github-light-default',
  dark: 'github-dark-default'
} as const
const PLAIN_LANGUAGES = new Set(['', 'text', 'plaintext', 'txt', 'plain', 'none'])
const LANGUAGE_ALIASES: Record<string, string> = {
  'shell-session': 'console',
  env: 'dotenv',
  conf: 'ini'
}
const MAX_CACHE_ENTRIES = 60
const highlightCache = new Map<string, Promise<HighlightedLines | null>>()
let highlighterPromise: Promise<SyntaxHighlighter> | null = null

function getHighlighter(): Promise<SyntaxHighlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      engine: createJavaScriptRegexEngine({ forgiving: true }),
      themes: [githubLight, githubDark],
      langs: [
        apache,
        bash,
        c,
        cpp,
        csharp,
        css,
        diff,
        dockerfile,
        dotenv,
        go,
        graphql,
        html,
        ini,
        java,
        javascript,
        json,
        jsonc,
        jsx,
        log,
        makefile,
        markdown,
        nginx,
        php,
        powershell,
        python,
        rust,
        shellsession,
        sql,
        sshConfig,
        systemd,
        toml,
        tsx,
        typescript,
        xml,
        yaml
      ]
    }).catch((error) => {
      highlighterPromise = null
      throw error
    })
  }
  return highlighterPromise
}

function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase().replace(/^language-/, '')
}

function toTokenStyle(style: TokenStyles | undefined): HighlightedTokenStyle | undefined {
  if (!style) return undefined
  const result: HighlightedTokenStyle = {}
  if (style.color) result.color = style.color
  if (style.bgColor) result.backgroundColor = style.bgColor
  if (typeof style.fontStyle === 'number' && style.fontStyle > 0) {
    if (style.fontStyle & 1) result.fontStyle = 'italic'
    if (style.fontStyle & 2) result.fontWeight = '700'
    const decorations: string[] = []
    if (style.fontStyle & 4) decorations.push('underline')
    if (style.fontStyle & 8) decorations.push('line-through')
    if (decorations.length > 0) result.textDecorationLine = decorations.join(' ')
  }
  return Object.keys(result).length > 0 ? result : undefined
}

export async function highlightCode(
  language: string,
  code: string
): Promise<HighlightedLines | null> {
  const normalizedLanguage = normalizeLanguage(language)
  if (!code || PLAIN_LANGUAGES.has(normalizedLanguage)) return null

  const cacheKey = `${normalizedLanguage}\u0000${code}`
  const cached = highlightCache.get(cacheKey)
  if (cached) return cached

  const pending = (async () => {
    const highlighter = await getHighlighter()
    const requestedLanguage = LANGUAGE_ALIASES[normalizedLanguage] ?? normalizedLanguage
    if (!highlighter.getLoadedLanguages().includes(requestedLanguage)) return null

    const lines = highlighter.codeToTokensWithThemes(code, {
      lang: requestedLanguage,
      themes: CODE_THEMES
    })
    return lines.map((line) =>
      line
        .map((token) => ({
          content: token.content,
          light: toTokenStyle(token.variants.light),
          dark: toTokenStyle(token.variants.dark)
        }))
        .filter((token) => token.content.length > 0)
    )
  })().catch(() => null)

  highlightCache.set(cacheKey, pending)
  if (highlightCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = highlightCache.keys().next().value
    if (oldestKey !== undefined) highlightCache.delete(oldestKey)
  }
  return pending
}
