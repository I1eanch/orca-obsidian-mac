import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { frontmatter, maskCode, sourceLinks } from './markdown-source.ts'
import type { Input, Mention, Output } from './protocol.ts'
import { noteHit, snippet } from './search.ts'
import type { VaultCache } from './vault-cache.ts'
import { entryStat, existing, expectedLine, NOTE_EXT, pathKey, relativePath, relativeTarget, replaceNote, vaultError, visiblePath } from './vault-files.ts'

const LIMIT = 50
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Сохраняем позиции строк и символов, но фраза не может пересечь маску.
const NON_PROSE = new RegExp([
  /%%[\s\S]*?%%|^[ \t]{0,3}\[[^\]\r\n]+\]:[^\r\n]*/.source,
  /<!--[\s\S]*?-->|<[!?](?:[^<>"']|"[^"]*"|'[^']*')+>|<\/?[a-z][\w-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/.source,
  /<[a-z][\w+.-]*:[^\s<>]+>|<(?:[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+)>/u.source,
  /\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>\0]+|#(?=[\p{L}\p{N}_/-])[\p{L}\p{N}\p{M}_/-]+/u.source,
  /(?<![\p{L}\p{N}.!#$%&'*+/=?^_`{|}~+-])[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~+-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+/u.source,
  /\[\^[^\]\r\n]+\]|\$\$[\s\S]*?\$\$|(?<![\\$])\$(?:\\.|[^$\r\n\\])+\$/.source,
].join('|'), 'gimu')

function phrase(value: string, folded = true): RegExp {
  let term = value.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (folded) term = term.replace(/[её]/gi, '[её]')
  return new RegExp(`(?<![\\p{L}\\p{N}])${term}(?![\\p{L}\\p{N}])`, folded ? 'iu' : 'u')
}

function locate(row: string, exact: RegExp): [start: number, end: number] | undefined {
  const normal = row.normalize('NFC')
  const match = exact.exec(normal)
  if (!match) return
  const from = match.index
  const to = from + match[0].length
  if (normal.length === row.length) return [from, to]
  let start = 0
  let at = 0
  for (const { index, segment } of GRAPHEMES.segment(row)) {
    const end = at + segment.normalize('NFC').length
    if (at <= from && from < end) start = index
    if (end >= to) return [start, index + segment.length]
    at = end
  }
}

function plainText(text: string, links: { at: number; after: number }[]): string {
  const bodyAt = frontmatter(text)?.end ?? 0
  const visible = maskCode(text, '\0')
  const out: string[] = []
  let cursor = bodyAt
  for (const { at, after } of links.sort((a, b) => a.at - b.at)) {
    if (after <= cursor) continue
    if (at > cursor) out.push(visible.slice(cursor, at))
    out.push('\0'.repeat(after - Math.max(at, cursor)))
    cursor = after
  }
  return text.slice(0, bodyAt).replace(/[^\r\n]/g, '\0') +
    (out.join('') + visible.slice(cursor)).replace(NON_PROSE, (match) => match.replace(/[^\r\n]/g, '\0'))
}

export function findMentions(cache: VaultCache, path: string): Mention[] {
  const index = cache.index
  const targetKey = pathKey(path)
  const target = index.files.findIndex((file) => pathKey(file.path) === targetKey)
  if (target < 0) return []
  const name = noteHit(index.files[target]).name
  if ([...name.normalize('NFC')].length < 4) return []
  const exact = phrase(name)
  const skip = new Set(index.in[target])
  const rootBase = join(cache.root, '_')
  const found: Mention[] = []
  for (const [i, file] of index.files.entries()) {
    if (i === target || skip.has(i) || !exact.test(file.text.normalize('NFC'))) continue
    const links = [...sourceLinks(file.text)]
    if (links.some((link) => {
      if (link.kind !== 'markdown' || link.image) return false
      const near = relativeTarget(file.path, link.target)?.path
      if (!near) return false
      if (pathKey(near) === targetKey) return true
      const fromRoot = relativeTarget(rootBase, link.target)?.path
      return fromRoot !== undefined && pathKey(fromRoot) === targetKey && !entryStat(near)?.isFile()
    })) continue
    const visible = plainText(file.text, links)
    const { name, folder } = noteHit(file)
    let start = 0
    let line = 1
    while (start < visible.length) {
      const nl = visible.indexOf('\n', start)
      const end = nl < 0 ? visible.length : nl - Number(file.text[nl - 1] === '\r')
      const match = locate(visible.slice(start, end), exact)
      if (match) {
        const [from, to] = match
        const row = file.text.slice(start, end)
        found.push({ note: file.path, name, folder, line, expected: row, text: row.slice(from, to), snippet: snippet(row, from, to - from) })
        if (found.length >= LIMIT) return found
      }
      if (nl < 0) break
      start = nl + 1
      line++
    }
  }
  return found
}

const PIPE = /(?<!\\)\|/
const TABLE_DIVIDER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t\r]*$/

function inTable(text: string, start: number, end: number): boolean {
  if (!PIPE.test(text.slice(start, end))) return false
  const next = text.indexOf('\n', end)
  if (next >= 0) {
    const after = text.indexOf('\n', next + 1)
    const row = text.slice(next + 1, after < 0 ? text.length : after)
    if (PIPE.test(row) && TABLE_DIVIDER.test(row)) return true
  }
  while (start > 0) {
    const last = start - 1
    start = text.lastIndexOf('\n', last - 1) + 1
    const row = text.slice(start, last)
    if (!PIPE.test(row)) break
    if (TABLE_DIVIDER.test(row)) return true
  }
  return false
}

export function linkMention(cache: VaultCache, input: Input<'vault.linkMention'>): Output<'vault.linkMention'> {
  const { root } = cache
  const note = visiblePath(root, input.note)
  const target = visiblePath(root, input.target)
  const rel = relativePath(root, target).replace(NOTE_EXT, '')
  const value = input.text
  if (!NOTE_EXT.test(note) || !NOTE_EXT.test(target) || /[\[\]|#^\r\n]/.test(rel) || !value.trim() || /[\r\n\0\]]/.test(value)) {
    throw vaultError('invalid_params', 'invalid mention or wiki target')
  }
  const stat = existing(root, note, 'file')
  existing(root, target, 'file')
  const source = readFileSync(note, 'utf8')
  const start = expectedLine(source, input.line, input.expected)
  const end = start + input.expected.length
  const row = plainText(source, [...sourceLinks(source)]).slice(start, end)
  const match = locate(row, phrase(value, false))
  if (!match) throw vaultError('conflict', 'mention no longer available')
  const [from, to] = match
  const alias = input.expected.slice(from, to).replace(/\|/g, '\\|')
  const divider = inTable(source, start, end) ? '\\|' : '|'
  const link = `[[${rel}${divider}${alias}]]`
  replaceNote(note, source.slice(0, start + from) + link + source.slice(start + to), stat.mode)
  cache.written(note)
  return { ok: true }
}
